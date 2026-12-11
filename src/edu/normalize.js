"use strict";
/* 强智原始数据 → Nexio 课表模型
   纯函数：不发请求、不读配置，只做字段映射与节次/周次归一化，100% 可单测。
   归一化结果同时产出前端「导入预览」所需的 schedule 载荷（settings/times/courses），
   前端无需再写第二套解析逻辑。 */
const crypto = require("node:crypto");

const MAX_NAME = 30;
const MAX_CLASSROOM = 20;
const MAX_TEACHER = 20;
const MAX_PERIOD_SECTIONS = 8; // 与前端 applyImportedTimeConfig 的 clamp(0,8) 对齐
const COLOR_COUNT = 11;        // 与前端 COURSE_COLORS 长度一致
const PERIODS = ["morning", "afternoon", "evening"];

const pad2 = (n) => String(n).padStart(2, "0");
const num = (v) => { const n = Number(v); return Number.isFinite(n) ? Math.trunc(n) : 0; };
const clip = (s, max) => String(s == null ? "" : s).trim().slice(0, max);
const toMin = (hm) => { const p = String(hm || "").split(":"); return num(p[0]) * 60 + num(p[1]); };

function timeOf(v) {
  const m = /^(\d{1,2}):(\d{2})/.exec(String(v || "").trim());
  return m ? `${pad2(num(m[1]))}:${m[2]}` : "";
}
function rangeOf(start, end) {
  const a = timeOf(start), b = timeOf(end);
  return a && b ? `${a}-${b}` : "";
}
function addDaysISO(iso, n) {
  const d = new Date(`${iso}T00:00:00Z`);
  if (Number.isNaN(d.getTime())) return iso;
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}
function todayISO(now) {
  const d = new Date(now);
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}
/** 稳定散列：同一门课多次导入颜色一致 */
function stableIndex(str, mod) {
  return crypto.createHash("sha1").update(String(str)).digest()[0] % mod;
}
/** [1,2,4] → [[1,2],[4,4]]：把节次列表切成连续区间 */
function contiguousRuns(list) {
  const nums = [...new Set(list.filter((n) => Number.isInteger(n) && n > 0))].sort((a, b) => a - b);
  const runs = [];
  for (const n of nums) {
    const last = runs[runs.length - 1];
    if (last && n === last[1] + 1) last[1] = n; else runs.push([n, n]);
  }
  return runs;
}

/** 第 1 周周一 → 开学日期（学年跨年时春季学期取次年） */
function classStartFrom(weekDates, xn, now) {
  const first = Array.isArray(weekDates) && weekDates.length ? weekDates[0] : null;
  if (!first) return "";
  const full = String(first.FullDay || first.fullDay || "");
  const fm = /^(\d{4})-(\d{2})-(\d{2})/.exec(full);
  if (fm) return `${fm[1]}-${fm[2]}-${fm[3]}`;
  const month = num(first.Month != null ? first.Month : first.month);
  const day = num(first.Day != null ? first.Day : first.day);
  if (month < 1 || month > 12 || day < 1 || day > 31) return "";
  let year = num(String(xn || "").slice(0, 4)) || new Date(now).getFullYear();
  if (month < 6) year += 1;
  return `${year}-${pad2(month)}-${pad2(day)}`;
}

/** 绝对节次表：1..(ZZXJS+SKJS+WZXJS)，每节属于哪个时段、是否有精确时间
    节次时间表可能只覆盖「上课」节次，此时早/晚自习按块归属并给出提示。 */
function buildSections(cfg, sectionTimes, warnings) {
  const zzx = Math.max(0, num(cfg.ZZXJS));
  const sk = Math.max(0, num(cfg.SKJS));
  const wzx = Math.max(0, num(cfg.WZXJS));
  const total = zzx + sk + wzx;
  if (!total) {
    warnings.push("未取到节次配置（ZZXJS/SKJS/WZXJS 为空），无法排课");
    return { sections: [], counts: { morning: 0, afternoon: 0, evening: 0 }, remap: new Map(), times: { morning: {}, afternoon: {}, evening: {} }, hasTimes: false };
  }

  const list = Array.isArray(sectionTimes) ? sectionTimes : [];
  const byJc = new Map();
  for (const s of list) {
    const range = rangeOf(s && s.KSSJ, s && s.JSSJ);
    if (range) byJc.set(num(s.JC), range);
  }
  const onlyClassBlock = list.length > 0 && list.length === sk && sk < total;
  const offset = onlyClassBlock ? zzx : 0;
  if (onlyClassBlock) warnings.push("节次时间表只覆盖上课节次，早/晚自习按默认作息估算，请在「上课时间」核对");

  const times = new Map();
  for (const [jc, range] of byJc) {
    const abs = jc + offset;
    if (abs >= 1 && abs <= total) times.set(abs, range);
  }

  const raw = [];
  let prev = "morning";
  for (let abs = 1; abs <= total; abs++) {
    const range = times.get(abs) || "";
    let period;
    if (abs <= zzx) period = "morning";                 // 早自习
    else if (abs > zzx + sk) period = "evening";        // 晚自习
    else if (range) {
      const start = toMin(range.split("-")[0]);
      period = start < 720 ? "morning" : start < 1080 ? "afternoon" : "evening";
    } else period = prev;
    prev = period;
    raw.push({ abs, period, range });
  }

  // 单段超过 8 节时前端会 clamp，必须在这里丢弃并重排绝对节次，否则课程会整体错位
  const sections = [];
  const counts = { morning: 0, afternoon: 0, evening: 0 };
  const remap = new Map();
  for (const s of raw) {
    if (counts[s.period] >= MAX_PERIOD_SECTIONS) {
      warnings.push(`第 ${s.abs} 节超出单段 ${MAX_PERIOD_SECTIONS} 节上限，已忽略`);
      continue;
    }
    counts[s.period] += 1;
    const next = sections.length + 1;
    remap.set(s.abs, next);
    sections.push({ ...s, abs: next });
  }

  const outTimes = { morning: {}, afternoon: {}, evening: {} };
  const rel = { morning: 0, afternoon: 0, evening: 0 };
  for (const s of sections) {
    rel[s.period] += 1;
    if (s.range) outTimes[s.period][rel[s.period]] = s.range;
  }
  const hasTimes = Object.values(outTimes).some((m) => Object.keys(m).length > 0);
  return { sections, counts, remap, times: outTimes, hasTimes };
}

/** 逐周聚合课程：同一选课课号 + 星期 + 节次区间 → 一门课，weeks 为实际出现周 */
function collectCourses(weeks, cfg, remap, warnings) {
  const zzx = Math.max(0, num(cfg.ZZXJS));
  const sk = Math.max(0, num(cfg.SKJS));
  const map = new Map();
  let dropped = 0;

  for (const wk of weeks) {
    const data = wk && wk.data;
    if (!data) continue;
    const groups = [
      ...(Array.isArray(data.kBPrints) ? data.kBPrints : []).map((item) => ({ item, kind: "kb" })),
      ...(Array.isArray(data.zWZXPrints) ? data.zWZXPrints : []).map((item) => ({ item, kind: "zwzx" })),
    ];
    for (const { item, kind } of groups) {
      if (!item || typeof item !== "object") continue;
      const day = num(item.XQJ);
      if (day < 1 || day > 7) {
        warnings.push(`第 ${wk.zc} 周有课程缺少星期字段，已忽略`);
        continue;
      }
      const isEvening = String(item.JD) === "2";
      const fallbackName = kind === "zwzx" ? (isEvening ? "晚自习" : "早自习") : "";
      const name = clip(item.KCMC || fallbackName, MAX_NAME);
      if (!name) {
        warnings.push(`第 ${wk.zc} 周有课程缺少名称，已忽略`);
        continue;
      }
      const list = Array.isArray(item.SJDXHList) && item.SJDXHList.length ? item.SJDXHList : [item.SJDXH];
      // 课表节次 = SJDXH + 早自习节数；晚自习再 + 上课节数（与学校前端一致）
      const base = kind === "kb" ? zzx : (isEvening ? zzx + sk : 0);
      const runs = contiguousRuns(list.map((n) => num(n) + base));
      if (!runs.length) {
        warnings.push(`「${name}」第 ${wk.zc} 周节次为空，已忽略`);
        continue;
      }
      const teacher = clip(item.JSXM, MAX_TEACHER);
      const classroom = clip(item.JSBH, MAX_CLASSROOM);
      const xkkh = String(item.XKKH || "").trim();
      for (const [s0, e0] of runs) {
        const s = remap.get(s0);
        const e = remap.get(e0);
        if (!s || !e) { dropped += 1; continue; }
        const key = `${xkkh || `${name}|${teacher}|${classroom}`}|${day}|${s}|${e}`;
        let rec = map.get(key);
        if (!rec) {
          rec = { xkkh, name, teacher, classroom, day, start: s, end: e, weeks: new Set() };
          map.set(key, rec);
        }
        rec.weeks.add(num(wk.zc));
      }
    }
  }
  if (dropped) warnings.push(`${dropped} 条课程节次超出可排范围，已忽略`);
  return [...map.values()];
}

function toCourses(records, semester, now) {
  return records
    .sort((a, b) => a.day - b.day || a.start - b.start || a.name.localeCompare(b.name, "zh-CN"))
    .map((r) => {
      const weeks = [...r.weeks].sort((a, b) => a - b);
      const gapped = weeks.some((w, i) => i > 0 && w !== weeks[i - 1] + 1);
      const id = crypto.createHash("sha1")
        .update(`${semester}|${r.xkkh}|${r.day}|${r.start}|${r.end}`)
        .digest("hex").slice(0, 10);
      return {
        id: `qz_${id}`,
        name: r.name,
        classroom: r.classroom,
        teacher: r.teacher,
        dayOfWeek: r.day,
        startSection: r.start,
        endSection: r.end,
        startWeek: weeks[0],
        endWeek: weeks[weeks.length - 1],
        weekType: 0,
        selectedWeeks: weeks,
        colorIndex: stableIndex(r.name, COLOR_COUNT),
        note: gapped ? "非连续周次（疑似调课/停课）" : "",
        weekNotes: {},
        lastModified: now,
        isCustomTime: false,
        customStartTime: null,
        customEndTime: null,
      };
    });
}

/** 校历节假日 → 连续日期合并成区间（先按日期去重，避免跨月重复返回） */
function groupHolidays(items) {
  const byDate = new Map();
  for (const i of Array.isArray(items) ? items : []) {
    if (!i || String(i.LX || "").trim() !== "节假日") continue;
    const date = String(i.NYR || "").trim();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || byDate.has(date)) continue;
    byDate.set(date, clip(i.BZ, 30) || "假期");
  }
  const days = [...byDate.entries()]
    .map(([date, name]) => ({ date, name }))
    .sort((a, b) => a.date.localeCompare(b.date));

  const out = [];
  for (const d of days) {
    const last = out[out.length - 1];
    if (last && last.name === d.name && addDaysISO(last.end, 1) === d.date) last.end = d.date;
    else out.push({ id: `qz_holiday_${out.length + 1}`, type: "holiday", name: d.name, start: d.date, end: d.date, followDay: 1 });
  }
  return out;
}

/** 原始数据 → 归一化结果 */
function normalize(raw, opts = {}) {
  const now = opts.now || Date.now();
  const warnings = [];
  const cfg = (raw && raw.config) || {};
  const xn = String((raw && raw.xn) || cfg.XN || "").trim();
  const xq = String((raw && raw.xq) || cfg.XQ || "").trim();
  const semester = `${xn}-${xq}`;

  const weekList = Array.isArray(raw && raw.weeks) ? raw.weeks : [];
  const totalWeeks = Math.min(30, Math.max(1, num(cfg.ZZC) || weekList.length || 20));

  let classStart = classStartFrom(raw && raw.weekDates, xn, now);
  if (!classStart) {
    classStart = todayISO(now);
    warnings.push("未取到第 1 周日期，开学日期暂用今天，请到「学期设置」核对");
  }

  const model = buildSections(cfg, raw && raw.sectionTimes, warnings);
  const records = collectCourses(weekList, cfg, model.remap, warnings);
  const courses = toCourses(records, semester, now);
  if (!courses.length) warnings.push("未解析到任何课程，请确认所选学期是否有课");

  const holidays = groupHolidays(raw && raw.holidays);
  const fetchedWeeks = weekList.filter((w) => w && w.data).length;
  const failedWeeks = weekList.filter((w) => !w || !w.data).map((w) => (w && w.zc) || 0).filter(Boolean);

  return {
    semester, xn, xq, classStart, totalWeeks,
    courses,
    counts: model.counts,
    times: model.times,
    hasTimes: model.hasTimes,
    settings: {
      morning_sections: model.counts.morning,
      afternoon_sections: model.counts.afternoon,
      evening_sections: model.counts.evening,
      class_duration: 45,
      break_duration: 10,
      long_break_enabled: false,
      smart_weekend: true,
      show_non_current_week: true,
      class_start_time: classStart,
      total_weeks: totalWeeks,
    },
    holidays,
    warnings: warnings.slice(0, 20),
    stats: {
      courseCount: courses.length,
      sectionCount: model.sections.length,
      fetchedWeeks,
      failedWeeks,
      holidayCount: holidays.length,
    },
  };
}

/** 前端「导入预览」可直接消费的载荷（与 parseImportJson 输出同构） */
function toImportPayload(n, opts = {}) {
  return {
    kind: "schedule",
    source: "qiangzhi",
    name: `强智 ${n.semester}`.slice(0, 20),
    courses: n.courses,
    settings: n.settings,
    times: n.times,
    counts: n.counts,
    hasTimes: n.hasTimes,
    hasSectionConfig: true,
    hasMeta: true,
    start: n.classStart,
    total: n.totalWeeks,
    warnings: n.warnings,
    holidays: n.holidays,
    meta: {
      source: "qiangzhi",
      xn: n.xn,
      xq: n.xq,
      semester: n.semester,
      importedAt: opts.now || Date.now(),
    },
  };
}

module.exports = {
  normalize, toImportPayload, groupHolidays, classStartFrom, contiguousRuns,
  buildSections, collectCourses, PERIODS, MAX_PERIOD_SECTIONS,
};
