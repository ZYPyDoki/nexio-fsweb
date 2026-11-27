"use strict";
const { core } = require("./helpers");
const planner = require("../src/core/planner");

module.exports = async ({ ok, eq }) => {
  const monday = core.toISO(core.mondayOf(new Date()));
  const tc = core.newTimeConfig(1, "默认");
  const sch = core.newSchedule("s1", "课表", 1, monday, 20);

  const mk = (id, day, s, e, extra = {}) => ({
    id, name: id, classroom: "A1", teacher: "T", dayOfWeek: day,
    startSection: s, endSection: e, startWeek: 1, endWeek: 20, weekType: 0, selectedWeeks: [], ...extra,
  });

  sch.courses = [mk("c1", 1, 1, 2), mk("c2", 1, 3, 4), mk("odd", 2, 1, 2, { weekType: 1 })];

  // 第 1 周周一：两门课
  const occ1 = core.occurrencesForDate(sch, tc, monday, [], 5);
  eq("周一识别 2 门课", occ1.map((o) => o.course.id).sort(), ["c1", "c2"]);
  eq("首节 08:00 → 提前 5 分钟 = 475 分钟", occ1.find((o) => o.course.id === "c1").target, 8 * 60 - 5);

  // 单周课在第 2 周不应出现
  const week2Tue = core.toISO(core.addDays(core.fromISO(monday), 8));
  const occ2 = core.occurrencesForDate(sch, tc, week2Tue, [], 5);
  eq("单周课在第 2 周被过滤", occ2.length, 0);

  // 节假日整天停课
  const occHoliday = core.occurrencesForDate(sch, tc, monday, [{ type: "holiday", start: monday, end: monday, name: "测试假" }], 5);
  eq("节假日不产生提醒", occHoliday.length, 0);

  // 调休：周一按周五的课
  sch.courses.push(mk("fri", 5, 1, 2));
  const occSwap = core.occurrencesForDate(sch, tc, monday, [{ type: "workswap", start: monday, end: monday, followDay: 5 }], 5);
  eq("调休日按 followDay 取课", occSwap.map((o) => o.course.id), ["fri"]);

  // 物化：只保留窗口内、且未过提醒点的任务
  const now = core.fromISO(monday).getTime() + 7 * 3600 * 1000; // 周一 07:00
  const state = { schedules: [sch], timeConfigs: [tc], activeScheduleId: "s1", holidays: [] };
  const rows = planner.planUser({ open_id: "ou_x", name: "甲" }, state, {
    now, leadMinutes: 5, horizonHours: 48, allSchedules: false,
  });
  ok("物化任务非空", rows.length > 0, `rows=${rows.length}`);
  ok("全部任务都在窗口内", rows.every((r) => r.dueAt >= now - 60000 && r.dueAt <= now + 48 * 3600000));
  ok("job_key 唯一", new Set(rows.map((r) => r.jobKey)).size === rows.length);
  ok("job_key 不超过 190 字符", rows.every((r) => r.jobKey.length <= 190));
  ok("飞书 uuid 不超过 50 字符", rows.every((r) => planner.jobUuid(r.jobKey).length <= 50));

  const first = rows.find((r) => r.payload.includes('"c1"'));
  eq("c1 提醒时刻 = 07:55", new Date(first.dueAt).toTimeString().slice(0, 5), "07:55");

  // 重组停课日不产生提醒
  const sch2 = core.newSchedule("s2", "重组课表", 1, monday, 20);
  sch2.courses = [mk("r1", 3, 1, 2)];
  sch2.reorgRules = [{ firstOriginalWeek: 1, firstStartWeekday: 1, firstEndWeekday: 3, secondOriginalWeek: 3, secondStartWeekday: 4, secondEndWeekday: 7 }];
  const pauseISO = core.toISO(core.addDays(core.fromISO(monday), 3)); // 第 1 周周四落在停课段
  ok("重组停课日判定成立", core.isReorgPause(sch2, pauseISO));
  eq("重组停课日无提醒", core.occurrencesForDate(sch2, tc, pauseISO, [], 5).length, 0);
};
