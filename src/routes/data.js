"use strict";
/* 课表数据与提醒设置：每个飞书用户只能读写自己的那一份 */
const { config } = require("../config");
const { db } = require("../db");
const { publicUser } = require("./auth");
const { buildTestCard } = require("../feishu/card");

const MAX_STATE_BYTES = 2 * 1024 * 1024;

function register(app, { client, scheduler, appUrl }) {
  app.get("/api/me", async (req, reply) => {
    const cur = await app.authenticate(req, reply);
    if (!cur) return;
    return { ok: true, user: publicUser(cur.user) };
  });

  app.get("/api/state", async (req, reply) => {
    const cur = await app.authenticate(req, reply);
    if (!cur) return;
    const u = cur.user;
    let state = null;
    if (u.state_json) { try { state = JSON.parse(u.state_json); } catch { state = null; } }
    return { ok: true, state, version: Number(u.state_version) || 0, updatedAt: Number(u.updated_at) || 0 };
  });

  /** 乐观并发：baseVersion 不匹配返回 409，前端可选择强制覆盖 */
  app.put("/api/state", async (req, reply) => {
    const cur = await app.authenticate(req, reply);
    if (!cur) return;
    const body = req.body || {};
    const state = body.state;
    if (!state || typeof state !== "object" || !Array.isArray(state.schedules)) {
      return reply.code(400).send({ ok: false, error: "state 结构不合法" });
    }
    const json = JSON.stringify(state);
    if (Buffer.byteLength(json, "utf8") > MAX_STATE_BYTES) {
      return reply.code(413).send({ ok: false, error: "课表数据过大（上限 2MB）" });
    }
    const curVersion = Number(cur.user.state_version) || 0;
    const base = Number(body.baseVersion);
    if (!body.force && Number.isFinite(base) && base !== curVersion) {
      return reply.code(409).send({ ok: false, error: "云端已有更新的版本", version: curVersion });
    }
    const next = curVersion + 1;
    await db().saveState(cur.user.open_id, json, next);
    const fresh = await db().getUser(cur.user.open_id);
    if (fresh.reminder_enabled) await scheduler.planForUser(fresh);
    return { ok: true, version: next };
  });

  app.get("/api/reminder", async (req, reply) => {
    const cur = await app.authenticate(req, reply);
    if (!cur) return;
    const u = cur.user;
    const now = Date.now();
    const rows = await db().upcoming(u.open_id, now - 3600000, now + 48 * 3600000, 60);
    const logs = await db().listLogs(u.open_id, 20);
    return {
      ok: true,
      enabled: !!u.reminder_enabled,
      leadMinutes: Number(u.lead_minutes) || config.reminder.leadMinutes,
      upcoming: rows.map((r) => {
        let p = {}; try { p = JSON.parse(r.payload); } catch { /* ignore */ }
        return {
          dueAt: Number(r.due_at),
          startAt: Number(p.startAt) || 0,
          dateISO: r.date_iso,
          course: p.course?.name || "",
          classroom: p.course?.classroom || "",
          status: r.status,
          sentAt: r.sent_at ? Number(r.sent_at) : null,
        };
      }),
      logs: logs.map((l) => ({
        at: Number(l.created_at), ok: !!l.ok, code: Number(l.code) || 0, msg: l.msg || "",
      })),
    };
  });

  app.put("/api/reminder", async (req, reply) => {
    const cur = await app.authenticate(req, reply);
    if (!cur) return;
    const enabled = !!req.body?.enabled;
    const lead = Math.min(60, Math.max(1, Number(req.body?.leadMinutes) || config.reminder.leadMinutes));
    if (enabled && !cur.user.state_json) {
      return reply.code(400).send({ ok: false, error: "请先上传课表再开启提醒" });
    }
    await db().setReminder(cur.user.open_id, enabled, lead);
    const fresh = await db().getUser(cur.user.open_id);
    if (enabled) await scheduler.planForUser(fresh);
    else await db().dropFuturePending(fresh.open_id, Date.now());
    return { ok: true, enabled, leadMinutes: lead };
  });

  /** 给自己发一张测试卡片，验证机器人可用范围与权限 */
  app.post("/api/reminder/test", async (req, reply) => {
    const cur = await app.authenticate(req, reply);
    if (!cur) return;
    const lead = Number(cur.user.lead_minutes) || config.reminder.leadMinutes;
    try {
      const res = await client.sendMessage({
        openId: cur.user.open_id,
        msgType: "interactive",
        content: buildTestCard({ appUrl: appUrl(), userName: cur.user.name, leadMinutes: lead }),
        uuid: `test-${cur.user.open_id}-${Math.floor(Date.now() / 60000)}`.slice(0, 50),
      });
      await db().addLog({ openId: cur.user.open_id, jobKey: "test", ok: true, code: 0, msg: res.messageId });
      return { ok: true, messageId: res.messageId };
    } catch (e) {
      await db().addLog({ openId: cur.user.open_id, jobKey: "test", ok: false, code: e.code || -1, msg: e.message });
      return reply.code(502).send({ ok: false, error: e.message, code: e.code });
    }
  });
}

module.exports = { register };
