"use strict";
/* 把用户课表物化成未来 N 小时的提醒任务 */
const crypto = require("node:crypto");
const core = require("./shared");

function sha1(s) { return crypto.createHash("sha1").update(s).digest("hex"); }

/** 飞书 uuid 上限 50 字符，用 job_key 的 sha1（40 字符）做幂等键 */
function jobUuid(jobKey) { return sha1(jobKey).slice(0, 40); }

function makeJobKey(openId, scheduleId, courseId, iso, startSection) {
  const raw = `${openId}|${scheduleId}|${courseId}|${iso}|${startSection}`;
  return raw.length <= 190 ? raw : `h|${sha1(raw)}`;
}

function timeConfigOf(state, sch) {
  return (state.timeConfigs || []).find((t) => t.id === sch.timeConfigId) || (state.timeConfigs || [])[0] || null;
}

function activeScheduleOf(state) {
  const list = state.schedules || [];
  return list.find((s) => s.id === state.activeScheduleId) || list[0] || null;
}

/** 单个用户 → 任务行（不含已过去的时刻） */
function planUser(user, state, opts) {
  const now = opts.now;
  const lead = opts.leadMinutes;
  const horizonMs = opts.horizonHours * 3600 * 1000;
  const holidays = state.holidays || [];
  const schedules = opts.allSchedules
    ? (state.schedules || [])
    : [activeScheduleOf(state)].filter(Boolean);

  const rows = [];
  const seen = new Set();
  const days = Math.ceil(horizonMs / 86400000) + 1;
  const baseDate = core.fromISO(core.toISO(new Date(now)));

  for (const sch of schedules) {
    const tc = timeConfigOf(state, sch);
    if (!tc) continue;
    for (let d = 0; d < days; d++) {
      const iso = core.toISO(core.addDays(baseDate, d));
      let occ = [];
      try { occ = core.occurrencesForDate(sch, tc, iso, holidays, lead); } catch { continue; }
      for (const it of occ) {
        const dayStart = core.fromISO(iso).getTime();
        const startAt = dayStart + it.start * 60000;
        const dueAt = startAt - lead * 60000;
        if (dueAt < now - 60000) continue;              // 已过提醒点
        if (dueAt > now + horizonMs) continue;          // 超出物化窗口
        const c = it.course;
        const jobKey = makeJobKey(user.open_id, sch.id, c.id, iso, c.startSection);
        if (seen.has(jobKey)) continue;
        seen.add(jobKey);
        rows.push({
          jobKey,
          openId: user.open_id,
          dateISO: iso,
          dueAt,
          createdAt: now,
          payload: JSON.stringify({
            course: c,
            tc,
            iso,
            minutes: lead,
            startAt,
            scheduleName: sch.name || "",
            userName: user.name || "",
          }),
        });
      }
    }
  }
  return rows;
}

module.exports = { planUser, jobUuid, makeJobKey, timeConfigOf, activeScheduleOf, sha1 };
