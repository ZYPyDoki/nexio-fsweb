"use strict";
/* 运维接口：仅 ADMIN_OPEN_IDS 内的飞书用户可访问 */
const { config } = require("../config");
const { db } = require("../db");

function register(app, { scheduler, client }) {
  async function guard(req, reply) {
    const cur = await app.authenticate(req, reply);
    if (!cur) return null;
    if (!config.adminOpenIds.includes(cur.user.open_id)) {
      reply.code(403).send({ ok: false, error: "需要管理员权限" });
      return null;
    }
    return cur;
  }

  app.get("/api/admin/stats", async (req, reply) => {
    if (!await guard(req, reply)) return;
    const jobs = await db().jobStats();
    return {
      ok: true,
      users: await db().countUsers(),
      jobs,
      scheduler: {
        lastTickAt: scheduler.state.lastTickAt,
        lastPlanAt: scheduler.state.lastPlanAt,
        lastPurgeAt: scheduler.state.lastPurgeAt,
        sent: scheduler.state.sent,
        failed: scheduler.state.failed,
        expired: scheduler.state.expired,
        planned: scheduler.state.planned,
      },
      feishu: client.stats,
      uptimeSec: Math.round(process.uptime()),
    };
  });

  app.get("/api/admin/users", async (req, reply) => {
    if (!await guard(req, reply)) return;
    const limit = Math.min(200, Math.max(1, Number(req.query?.limit) || 50));
    const offset = Math.max(0, Number(req.query?.offset) || 0);
    return { ok: true, users: await db().listUsers(limit, offset) };
  });

  app.get("/api/admin/logs", async (req, reply) => {
    if (!await guard(req, reply)) return;
    const limit = Math.min(200, Math.max(1, Number(req.query?.limit) || 50));
    return { ok: true, logs: await db().listLogs(null, limit) };
  });

  app.post("/api/admin/rebuild", async (req, reply) => {
    if (!await guard(req, reply)) return;
    const n = await scheduler.planAll();
    return { ok: true, planned: n };
  });

  app.post("/api/admin/tick", async (req, reply) => {
    if (!await guard(req, reply)) return;
    return { ok: true, result: await scheduler.tick() };
  });
}

module.exports = { register };
