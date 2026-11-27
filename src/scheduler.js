"use strict";
/* 调度器：物化任务 → 每分钟投递 → 失败退避重试 → 定期清理
   幂等三重保障：job_key 唯一索引 + 状态机 + 飞书 uuid（1 小时内同 uuid 至多一条） */
const { config } = require("./config");
const { db } = require("./db");
const planner = require("./core/planner");
const { buildReminderCard } = require("./feishu/card");
const { RateLimiter } = require("./ratelimit");

function create({ client, limiter, appUrl, logger = console }) {
  const rl = limiter || new RateLimiter(config.limit);
  const state = {
    lastTickAt: 0, lastPlanAt: 0, lastPurgeAt: 0,
    sent: 0, failed: 0, expired: 0, planned: 0,
    running: false, planning: false,
  };

  function parseState(row) {
    try { return JSON.parse(row.state_json); } catch { return null; }
  }

  /** 重排单个用户：删掉未来未发的，再按最新课表物化 */
  async function planForUser(row, { now = Date.now() } = {}) {
    const st = parseState(row);
    if (!st) return 0;
    const lead = Number(row.lead_minutes) || config.reminder.leadMinutes;
    const rows = planner.planUser(row, st, {
      now,
      leadMinutes: lead,
      horizonHours: config.reminder.horizonHours,
      allSchedules: config.reminder.allSchedules,
    });
    await db().dropFuturePending(row.open_id, now);
    const n = await db().insertJobs(rows);
    state.planned += n;
    return n;
  }

  async function planAll({ now = Date.now() } = {}) {
    if (state.planning) return 0;
    state.planning = true;
    try {
      const users = await db().listReminderUsers();
      let total = 0;
      for (const u of users) {
        try { total += await planForUser(u, { now }); }
        catch (e) { logger.error?.(`[plan] ${u.open_id} 失败：${e.message}`); }
      }
      state.lastPlanAt = now;
      return total;
    } finally { state.planning = false; }
  }

  async function deliver(job) {
    const payload = JSON.parse(job.payload);
    const card = buildReminderCard({
      course: payload.course,
      tc: payload.tc,
      iso: payload.iso,
      minutes: payload.minutes,
      appUrl: appUrl(),
      scheduleName: payload.scheduleName,
    });
    const ok = await rl.acquire(job.open_id);
    if (!ok) throw new Error("限速等待超时");
    return client.sendMessage({
      openId: job.open_id,
      msgType: "interactive",
      content: card,
      uuid: planner.jobUuid(job.job_key),
    });
  }

  /** 一次投递扫描 */
  async function tick({ now = Date.now(), limit } = {}) {
    if (state.running) return { skipped: true };
    state.running = true;
    const out = { due: 0, sent: 0, failed: 0, expired: 0 };
    try {
      const graceMs = config.reminder.graceMinutes * 60000;
      // 超过宽限期还没发出去的，标记过期而不是补发陈旧提醒
      const stale = await db().dueJobs(now - graceMs, 365 * 86400000, 200);
      if (stale.length) {
        await db().markExpired(stale.map((j) => j.id));
        out.expired = stale.length;
        state.expired += stale.length;
      }

      const jobs = await db().dueJobs(now, graceMs, limit || config.reminder.batchSize);
      out.due = jobs.length;
      for (const job of jobs) {
        try {
          const res = await deliver(job);
          await db().markSent(job.id, res.messageId, now);
          await db().addLog({ openId: job.open_id, jobKey: job.job_key, ok: true, code: 0, msg: res.messageId, at: now });
          out.sent += 1; state.sent += 1;
        } catch (e) {
          const attempts = Number(job.attempts) + 1;
          const backoff = Math.min(60000, 5000 * 2 ** (attempts - 1));
          await db().markFailed(job.id, e.message, attempts, config.reminder.maxAttempts, backoff, now);
          await db().addLog({ openId: job.open_id, jobKey: job.job_key, ok: false, code: e.code || -1, msg: e.message, at: now });
          out.failed += 1; state.failed += 1;
        }
      }
      state.lastTickAt = now;
      return out;
    } finally { state.running = false; }
  }

  async function purge({ now = Date.now() } = {}) {
    const before = now - config.reminder.keepDays * 86400000;
    await db().purgeJobs(before);
    await db().purgeLogs(before);
    await db().purgeSessions();
    state.lastPurgeAt = now;
  }

  return { planForUser, planAll, tick, purge, deliver, state, limiter: rl };
}

module.exports = { create };
