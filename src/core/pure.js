/* ============================================================
   00 · 纯逻辑核心（浏览器 / 服务端共用同一份源码）
   - 不依赖 DOM、localStorage、全局状态 S
   - 浏览器：由 build.py 打进单文件 IIFE
   - 服务端：server/src/core/shared.js 直接 require 本文件
   修改这里等于同时修改两端，禁止在服务端另写一份排课逻辑。
   ============================================================ */

const PERIOD_META = {
  morning: { label: "上午", startH: "morningStartHour", startM: "morningStartMinute", count: "morningSections", longBreak: "longBreakMorning", longBreakSec: "longBreakMorningSection" },
  afternoon: { label: "下午", startH: "afternoonStartHour", startM: "afternoonStartMinute", count: "afternoonSections", longBreak: "longBreakAfternoon", longBreakSec: "longBreakAfternoonSection" },
  evening: { label: "晚上", startH: "eveningStartHour", startM: "eveningStartMinute", count: "eveningSections", longBreak: "longBreakEvening", longBreakSec: "longBreakEveningSection" },
};

/* ── 通用小工具 ─────────────────────────────────────────── */
const pad2 = (n) => String(n).padStart(2, "0");

const clamp = (v, min, max) => Math.min(max, Math.max(min, v));

const clone = (v) => JSON.parse(JSON.stringify(v));

function fromISO(s) {
  if (!s) return new Date();
  const parts = String(s).replace(/\//g, "-").split("-").map(Number);
  if (parts.length !== 3 || parts.some((n) => !Number.isFinite(n))) return new Date();
  return new Date(parts[0], parts[1] - 1, parts[2]);
}

function toISO(d) {
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

function addDays(d, n) {
  const x = new Date(d.getFullYear(), d.getMonth(), d.getDate());
  x.setDate(x.getDate() + n);
  return x;
}

function addDaysISO(iso, n) { return toISO(addDays(fromISO(iso), n)); }

function mondayOf(d) {
  const dow = d.getDay(); // 0 = Sunday
  const offset = dow === 0 ? -6 : 1 - dow;
  return addDays(d, offset);
}

function diffDays(a, b) {
  const A = new Date(a.getFullYear(), a.getMonth(), a.getDate());
  const B = new Date(b.getFullYear(), b.getMonth(), b.getDate());
  return Math.round((A - B) / 86400000);
}

function weekdayIndex(d) { return d.getDay() === 0 ? 7 : d.getDay(); }

function todayISO() { return toISO(new Date()); }

const toMin = (hm) => { const p = String(hm || "").split(":"); return (+p[0] || 0) * 60 + (+p[1] || 0); };

const toHM = (m) => `${pad2(Math.floor((m % 1440 + 1440) % 1440 / 60))}:${pad2((m % 60 + 60) % 60)}`;

function newTimeConfig(id, name) {
  return {
    id, name: name || "默认配置",
    morningSections: 4, afternoonSections: 4, eveningSections: 3,
    classDuration: 45, shortBreak: 10,
    longBreakEnabled: true,
    longBreakMorning: 20, longBreakAfternoon: 15, longBreakEvening: 15,
    longBreakMorningSection: 2, longBreakAfternoonSection: 2, longBreakEveningSection: 2,
    morningStartHour: 8, morningStartMinute: 0,
    afternoonStartHour: 14, afternoonStartMinute: 0,
    eveningStartHour: 18, eveningStartMinute: 30,
    sectionTimes: {}, sectionNames: {}, specialBlocks: [],
  };
}

function newSchedule(id, name, timeConfigId, classStart, totalWeeks) {
  return {
    id, name, folderId: null, timeConfigId,
    currentWeek: 1, totalWeeks: totalWeeks || 20,
    classStart: classStart || todayISO(),
    smartWeekend: true, showNonCurrentWeek: true,
    reorgRules: [],
    courses: [],
  };
}

function totalSections(tc) {
  return (tc.morningSections || 0) + (tc.afternoonSections || 0) + (tc.eveningSections || 0);
}

function sectionPeriod(tc, n) {
  if (n <= tc.morningSections) return "morning";
  if (n <= tc.morningSections + tc.afternoonSections) return "afternoon";
  return "evening";
}

function sectionPeriodIndex(tc, n) {
  if (n <= tc.morningSections) return n;
  if (n <= tc.morningSections + tc.afternoonSections) return n - tc.morningSections;
  return n - tc.morningSections - tc.afternoonSections;
}

function computeSectionTimes(tc) {
  const out = {};
  let abs = 0;
  for (const key of ["morning", "afternoon", "evening"]) {
    const m = PERIOD_META[key];
    const count = tc[m.count] || 0;
    let cur = (tc[m.startH] || 0) * 60 + (tc[m.startM] || 0);
    const dur = Math.max(1, tc.classDuration || 45);
    const lb = tc.longBreakEnabled ? tc[m.longBreak] || 0 : 0;
    const lbSec = tc[m.longBreakSec] || 2;
    for (let i = 1; i <= count; i++) {
      abs += 1;
      const end = cur + dur;
      out[abs] = `${toHM(cur)}-${toHM(end)}`;
      cur = end;
      if (i < count) cur += i === lbSec ? lb : Math.max(0, tc.shortBreak || 0);
    }
  }
  return out;
}

function absSectionTimes(tc) {
  const base = computeSectionTimes(tc);
  const out = { ...base };
  for (const k in tc.sectionTimes || {}) {
    const m = /^([a-z]+)_(\d+)$/.exec(k);
    if (!m || !tc.sectionTimes[k]) continue;
    const idx = m[1] === "morning" ? +m[2]
      : m[1] === "afternoon" ? tc.morningSections + +m[2]
      : tc.morningSections + tc.afternoonSections + +m[2];
    out[idx] = tc.sectionTimes[k];
  }
  return out;
}

function absSectionNames(tc) {
  const out = {};
  for (const k in tc.sectionNames || {}) {
    const m = /^([a-z]+)_(\d+)$/.exec(k);
    if (!m || !tc.sectionNames[k]) continue;
    const idx = m[1] === "morning" ? +m[2]
      : m[1] === "afternoon" ? tc.morningSections + +m[2]
      : tc.morningSections + tc.afternoonSections + +m[2];
    out[idx] = tc.sectionNames[k];
  }
  return out;
}

function sectionRange(tc, n) {
  const t = absSectionTimes(tc)[n] || "";
  return t ? { start: toMin(t.split("-")[0]), end: toMin(t.split("-")[1]) } : null;
}

function reorgRulesOf(sch) {
  return (sch.reorgRules || []).slice().sort((a, b) => a.firstOriginalWeek - b.firstOriginalWeek);
}

function reorgValidationError(rules, totalWeeks) {
  if (totalWeeks <= 0) return "当前课表总周数无效";
  let compressed = 0, prevEnd = -Infinity;
  const ordered = rules.slice().sort((a, b) => a.firstOriginalWeek - b.firstOriginalWeek);
  for (const r of ordered) {
    if (r.firstOriginalWeek < 1 || r.secondOriginalWeek < 1 ||
      r.firstEndWeekday < 1 || r.firstEndWeekday > 6 || r.firstStartWeekday !== 1 ||
      r.secondEndWeekday !== 7 || r.secondStartWeekday < 2 || r.secondStartWeekday > 7) {
      return "第一段须从星期一开始，第二段须延续到星期日";
    }
    if (r.secondOriginalWeek <= r.firstOriginalWeek) return "第二段原始周必须晚于第一段";
    if (r.secondStartWeekday !== r.firstEndWeekday + 1) return "两段星期必须连续组成完整教学周";
    const target = r.firstOriginalWeek - compressed;
    if (target < 1 || target > totalWeeks) return "重组后的教学周超出当前课表总周数";
    const spanStart = (r.firstOriginalWeek - 1) * 7;
    const spanEnd = (r.secondOriginalWeek - 1) * 7 + 6;
    if (spanStart <= prevEnd) return "教学周重组规则的日期范围不能重叠";
    prevEnd = spanEnd;
    compressed += r.secondOriginalWeek - r.firstOriginalWeek;
  }
  return null;
}

/** 日历日期 → {week, weekday|null, pause} */
function reorgMapDate(classStart, iso, rules) {
  const monday = mondayOf(fromISO(classStart));
  const date = fromISO(iso);
  const off = diffDays(date, monday);
  const dow = weekdayIndex(date);
  let compressed = 0;
  for (const r of rules.slice().sort((a, b) => a.firstOriginalWeek - b.firstOriginalWeek)) {
    const firstStart = (r.firstOriginalWeek - 1) * 7 + r.firstStartWeekday - 1;
    const firstEnd = (r.firstOriginalWeek - 1) * 7 + r.firstEndWeekday - 1;
    const secondStart = (r.secondOriginalWeek - 1) * 7 + r.secondStartWeekday - 1;
    const secondEnd = (r.secondOriginalWeek - 1) * 7 + r.secondEndWeekday - 1;
    if (off < firstStart) break;
    const target = r.firstOriginalWeek - compressed;
    if (off <= firstEnd) return { week: target, weekday: dow, pause: false };
    if (off < secondStart) return { week: target, weekday: null, pause: true };
    if (off <= secondEnd) return { week: target, weekday: dow, pause: false };
    compressed += r.secondOriginalWeek - r.firstOriginalWeek;
  }
  return { week: Math.floor(off / 7) + 1 - compressed, weekday: dow, pause: false };
}

/** 教学周 + 星期 → 实际日历日期（重组周跨原始周取日期） */
function reorgDateForPosition(classStart, week, day, rules) {
  if (day < 1 || day > 7) return null;
  const monday = mondayOf(fromISO(classStart));
  if (week < 1) return addDays(monday, (week - 1) * 7 + (day - 1));
  let compressed = 0;
  for (const r of rules.slice().sort((a, b) => a.firstOriginalWeek - b.firstOriginalWeek)) {
    const target = r.firstOriginalWeek - compressed;
    if (week === target) {
      const original = day >= r.firstStartWeekday && day <= r.firstEndWeekday ? r.firstOriginalWeek
        : day >= r.secondStartWeekday && day <= r.secondEndWeekday ? r.secondOriginalWeek : null;
      if (original == null) return null;
      return addDays(monday, (original - 1) * 7 + (day - 1));
    }
    if (week > target) compressed += r.secondOriginalWeek - r.firstOriginalWeek;
    else break;
  }
  return addDays(monday, (week + compressed - 1) * 7 + (day - 1));
}

/** 被重组占用的教学周编号集合 */
function reorgTeachingWeeks(rules) {
  let compressed = 0;
  return rules.slice().sort((a, b) => a.firstOriginalWeek - b.firstOriginalWeek).map((r) => {
    const w = r.firstOriginalWeek - compressed;
    compressed += r.secondOriginalWeek - r.firstOriginalWeek;
    return w;
  });
}

function isReorgPause(sch, iso) {
  const rules = reorgRulesOf(sch);
  return rules.length ? reorgMapDate(sch.classStart, iso, rules).pause : false;
}

function weekNumberForDate(sch, iso) {
  const rules = reorgRulesOf(sch);
  if (rules.length) return reorgMapDate(sch.classStart, iso, rules).week;
  const startMonday = mondayOf(fromISO(sch.classStart));
  const targetMonday = mondayOf(fromISO(iso));
  return Math.floor(diffDays(targetMonday, startMonday) / 7) + 1;
}

function dateForWeekDay(sch, week, day) {
  const rules = reorgRulesOf(sch);
  if (rules.length) {
    const d = reorgDateForPosition(sch.classStart, week, day, rules);
    if (d) return d;
  }
  return addDays(mondayOf(fromISO(sch.classStart)), (week - 1) * 7 + (day - 1));
}

function courseWeeks(c) {
  if (Array.isArray(c.selectedWeeks) && c.selectedWeeks.length) return c.selectedWeeks.slice();
  const out = [];
  const start = Math.min(c.startWeek || 1, c.endWeek || 1);
  const end = Math.max(c.startWeek || 1, c.endWeek || 1);
  for (let w = start; w <= end; w++) {
    if (c.weekType === 1 && w % 2 === 0) continue;
    if (c.weekType === 2 && w % 2 === 1) continue;
    out.push(w);
  }
  return out;
}

function isCourseActive(c, week) {
  return courseWeeks(c).includes(week);
}

function courseWeekText(c) {
  if (c.selectedWeeks && c.selectedWeeks.length) return `第 ${c.selectedWeeks.join("、")} 周`;
  const base = `第 ${c.startWeek}-${c.endWeek} 周`;
  if (c.weekType === 1) return base + " · 单周";
  if (c.weekType === 2) return base + " · 双周";
  return base + " · 全周";
}

function effectiveCourseStart(c, tc) {
  if (c.isCustomTime && c.customStartTime && c.customEndTime) return toMin(c.customStartTime);
  const r = sectionRange(tc, c.startSection);
  return r ? r.start : null;
}

function effectiveCourseEnd(c, tc) {
  if (c.isCustomTime && c.customStartTime && c.customEndTime) {
    const s = toMin(c.customStartTime), e = toMin(c.customEndTime);
    return e <= s ? e + 1440 : e;
  }
  const r = sectionRange(tc, c.endSection);
  return r ? r.end : null;
}

function courseTimeText(c, tc) {
  if (c.isCustomTime && c.customStartTime && c.customEndTime) {
    return `${c.customStartTime}-${c.customEndTime}`;
  }
  const s = sectionRange(tc, c.startSection), e = sectionRange(tc, c.endSection);
  if (!s || !e) return "";
  return `${toHM(s.start)}-${toHM(e.end)}`;
}

/* ── 视图数据 ───────────────────────────────────────────── */

/* ── 节假日 / 列信息 / 提醒窗口（显式传入 holidays，便于服务端复用） ── */

function holidayForIn(holidays, iso) {
  const list = (holidays || []).filter((h) => iso >= (h.start || h.date) && iso <= (h.end || h.start || h.date));
  return list.find((h) => h.type === "workswap") || list[0] || null;
}

function dayColumnInfoPure(sch, week, day, holidays) {
  const date = dateForWeekDay(sch, week, day);
  const iso = toISO(date);
  const holiday = holidayForIn(holidays, iso);
  let displayDay = day, displayWeek = week, isHoliday = false, isWorkSwap = false, holidayName = "";
  if (holiday) {
    holidayName = holiday.name || (holiday.type === "workswap" ? "调休" : "假期");
    if (holiday.type === "workswap") {
      isWorkSwap = true;
      displayDay = clamp(holiday.followDay || day, 1, 7);
    } else {
      isHoliday = true;
    }
  }
  const courses = isHoliday ? [] : sch.courses.filter((c) => c.dayOfWeek === displayDay);
  return { day, date, iso, displayDay, displayWeek, courses, isHoliday, isWorkSwap, holidayName, holiday };
}

/** 某天所有需要提醒的课（含重组停课、节假日、单双周过滤） */
function occurrencesForDate(sch, tc, iso, holidays, minutes) {
  if (!sch || !tc) return [];
  if (isReorgPause(sch, iso)) return [];
  const week = weekNumberForDate(sch, iso);
  if (week < 1 || week > sch.totalWeeks) return [];
  const info = dayColumnInfoPure(sch, week, weekdayIndex(fromISO(iso)), holidays);
  if (info.isHoliday) return [];
  return info.courses
    .filter((c) => isCourseActive(c, info.displayWeek))
    .map((c) => ({ course: c, displayWeek: info.displayWeek, start: effectiveCourseStart(c, tc) }))
    .filter((x) => x.start != null)
    .map((x) => ({ ...x, target: x.start - minutes }));
}

/* 服务端入口：浏览器 IIFE 内 module 未定义，此块自动跳过 */
if (typeof module !== "undefined" && module.exports) {
  module.exports = {
    PERIOD_META, pad2, clamp, clone, fromISO, toISO, addDays, addDaysISO, mondayOf, diffDays,
    weekdayIndex, todayISO, toMin, toHM, newTimeConfig, newSchedule, totalSections, sectionPeriod,
    sectionPeriodIndex, computeSectionTimes, absSectionTimes, absSectionNames, sectionRange,
    reorgRulesOf, reorgValidationError, reorgMapDate, reorgDateForPosition, reorgTeachingWeeks,
    isReorgPause, weekNumberForDate, dateForWeekDay, courseWeeks, isCourseActive, courseWeekText,
    effectiveCourseStart, effectiveCourseEnd, courseTimeText,
    holidayForIn, dayColumnInfoPure, occurrencesForDate,
  };
}
