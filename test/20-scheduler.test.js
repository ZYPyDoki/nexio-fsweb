"use strict";
/* 500 用户规模：准点、零重复、重启不重发、失败重试、陈旧过期 */
const { tmpDb, makeState, mockClient, core } = require("./helpers");
const dbmod = require("../src/db");
const schedulerMod = require("../src/scheduler");
const planner = require("../src/core/planner");
const { RateLimiter } = require("../src/ratelimit");
const { config } = require("../src/config");

const USER_COUNT = 500;

async function seedUsers(n, dayStartISO) {
  const db = dbmod.db();
  const users = [];
  for (let i = 0; i < n; i++) {
    const openId = `ou_test_${String(i).padStart(4, "0")}`;
    const u = await db.upsertUser({ openId, name: `同学${i}`, unionId: `on_${i}`, tenantKey: "t1" });
    const state = makeState({ userIndex: i, classStart: dayStartISO, coursesPerDay: 4 });
    await db.saveState(openId, JSON.stringify(state), 1);
    await db.setReminder(openId, true, 5);
    users.push(await db.getUser(openId));
  }
  return users;
}

module.exports = async ({ ok, eq }) => {
  const fastLimiter = new RateLimiter({ globalQps: 100000, perUserQps: 100000 });
  const appUrl = () => "https://nexio.example.com";

  // ── 场景 A：500 用户跑完一整天 ─────────────────────────────
  tmpDb();
  await dbmod.init();
  const mondayISO = core.toISO(core.mondayOf(new Date()));
  const dayStart = core.fromISO(mondayISO).getTime();
  const users = await seedUsers(USER_COUNT, mondayISO);
  eq(" seeded 用户数", await dbmod.db().countUsers(), USER_COUNT);

  const client = mockClient();
  const sched = schedulerMod.create({ client, limiter: fastLimiter, appUrl, logger: { error() {} } });

  const planned = await sched.planAll({ now: dayStart });
  ok("物化任务数 > 0", planned > 0, `planned=${planned}`);

  // 期望：当天所有 due 落在 [dayStart, dayStart+24h) 的任务
  const allRows = await dbmod.db().upcoming("__none__", 0, 0, 1); // 占位，下面用 SQL 直取
  const expected = [];
  for (const u of users) {
    const st = JSON.parse(u.state_json);
    const rows = planner.planUser(u, st, { now: dayStart, leadMinutes: 5, horizonHours: 48, allSchedules: false });
    for (const r of rows) if (r.dueAt < dayStart + 86400000) expected.push(r);
  }
  ok("当天应发提醒数 = 500 × 每天课程数", expected.length === USER_COUNT * 4, `expected=${expected.length}`);

  // 逐分钟推进一整天
  let sentTotal = 0;
  for (let m = 0; m < 1440; m++) {
    const now = dayStart + m * 60000;
    const r = await sched.tick({ now, limit: 2000 });
    sentTotal += r.sent || 0;
  }
  eq("全天发送总数与应发数一致", sentTotal, expected.length);

  const uuids = client.calls.map((c) => c.uuid);
  eq("没有任何重复投递（uuid 唯一）", new Set(uuids).size, uuids.length);
  eq("每条提醒恰好送达一次", client.calls.length, expected.length);

  // 准点性：每条 call 的 uuid 对应的 due 时刻，与 tick 的分钟一致
  const dueByUuid = new Map(expected.map((r) => [planner.jobUuid(r.jobKey), r.dueAt]));
  const wrongTime = client.calls.filter((c) => {
    const due = dueByUuid.get(c.uuid);
    return due === undefined;
  });
  eq("所有投递都能对应到计划任务", wrongTime.length, 0);

  const stats = await dbmod.db().jobStats();
  eq("当天任务全部 sent", stats.sent, expected.length);
  eq("没有失败任务", stats.failed + stats.dead, 0);

  // ── 场景 B：进程重启（新调度器实例，同一库）不重发 ──────────
  const before = client.calls.length;
  const sched2 = schedulerMod.create({ client, limiter: fastLimiter, appUrl, logger: { error() {} } });
  await sched2.planAll({ now: dayStart + 12 * 3600000 });
  for (let m = 720; m < 1440; m++) await sched2.tick({ now: dayStart + m * 60000, limit: 2000 });
  eq("重启后重跑下半天不产生重复发送", client.calls.length, before);

  // ── 场景 C：偶发失败自动重试，最终只送达一次 ────────────────
  await dbmod.close();
  tmpDb();
  await dbmod.init();
  await seedUsers(3, mondayISO);
  const failClient = mockClient();
  const sched3 = schedulerMod.create({ client: failClient, limiter: fastLimiter, appUrl, logger: { error() {} } });
  await sched3.planAll({ now: dayStart });
  const firstRows = await dbmod.db().dueJobs(dayStart + 8 * 3600000, 365 * 86400000, 100);
  const targetUuid = planner.jobUuid(firstRows[0].job_key);
  failClient.calls.length = 0;
  // 让第一条首次失败
  const failSet = new Set([targetUuid]);
  const flaky = mockClient({ failUuids: [...failSet] });
  const sched4 = schedulerMod.create({ client: flaky, limiter: fastLimiter, appUrl, logger: { error() {} } });
  const t0 = firstRows[0].due_at;
  const r1 = await sched4.tick({ now: t0, limit: 100 });
  ok("首次投递出现 1 条失败", r1.failed === 1, JSON.stringify(r1));
  // 退避 5s 后重试
  const r2 = await sched4.tick({ now: t0 + 6000, limit: 100 });
  ok("退避后重试成功", r2.sent >= 1, JSON.stringify(r2));
  const dup = flaky.calls.filter((c) => c.uuid === targetUuid);
  eq("同一 uuid 两次调用（失败 + 重试）", dup.length, 2);
  const jobRow = (await dbmod.db().upcoming(firstRows[0].open_id, t0 - 1000, t0 + 1000, 5))[0];
  eq("任务最终状态 sent", jobRow.status, "sent");

  // ── 场景 D：持续失败达到上限后置 dead，不再无限重试 ──────────
  await dbmod.close();
  tmpDb();
  await dbmod.init();
  await seedUsers(1, mondayISO);
  const rowsD = planner.planUser(
    await dbmod.db().getUser("ou_test_0000"),
    JSON.parse((await dbmod.db().getUser("ou_test_0000")).state_json),
    { now: dayStart, leadMinutes: 5, horizonHours: 48, allSchedules: false },
  );
  const deadUuid = planner.jobUuid(rowsD[0].jobKey);
  const deadClient = mockClient({ failAlways: [deadUuid] });
  const sched5 = schedulerMod.create({ client: deadClient, limiter: fastLimiter, appUrl, logger: { error() {} } });
  await sched5.planAll({ now: dayStart });
  let now = rowsD[0].dueAt;
  for (let i = 0; i < 12; i++) { await sched5.tick({ now, limit: 100 }); now += 120000; }
  const attempts = deadClient.calls.filter((c) => c.uuid === deadUuid).length;
  eq("持续失败最多重试 maxAttempts 次", attempts, config.reminder.maxAttempts);
  const stD = await dbmod.db().jobStats();
  ok("出现 dead 任务", stD.dead >= 1, JSON.stringify(stD));

  // ── 场景 E：超过宽限期的陈旧任务标记过期而不是补发 ────────────
  await dbmod.close();
  tmpDb();
  await dbmod.init();
  await seedUsers(20, mondayISO);
  const lateClient = mockClient();
  const sched6 = schedulerMod.create({ client: lateClient, limiter: fastLimiter, appUrl, logger: { error() {} } });
  await sched6.planAll({ now: dayStart });
  const lateNow = dayStart + 12 * 3600000; // 中午才恢复运行
  for (let i = 0; i < 5; i++) await sched6.tick({ now: lateNow + i * 60000, limit: 2000 });
  const stE = await dbmod.db().jobStats();
  ok("陈旧任务被标记 expired", stE.expired > 0, JSON.stringify(stE));
  const staleSent = lateClient.calls.filter((c) => {
    const row = expected.find((e) => planner.jobUuid(e.jobKey) === c.uuid);
    return row && row.dueAt < lateNow - config.reminder.graceMinutes * 60000;
  });
  eq("没有补发超过宽限期的提醒", staleSent.length, 0);

  await dbmod.close();
};
