"use strict";
/* 教务导入路由：必须飞书登录才能使用
   凭据纪律：只接收前端本地算好的 MD5，登录一次即丢弃；不写库、不写日志、不回显。 */
const { config } = require("../config");
const { db } = require("../db");

const MD5_RE = /^[0-9A-F]{32}$/;
const USER_RE = /^[A-Za-z0-9_-]{2,32}$/;

const ERROR_MAP = {
  EDU_LOGIN_FAILED: [422, "学号或密码不正确，教务系统拒绝登录"],
  EDU_CAPTCHA_REQUIRED: [409, "教务系统要求验证码"],
  EDU_UNAUTHORIZED: [502, "教务系统登录已失效，请重试"],
  EDU_TIMEOUT: [504, "教务系统响应超时，请稍后重试"],
  EDU_NETWORK: [502, "无法连接教务系统"],
  EDU_HTTP: [502, "教务系统返回异常状态"],
  EDU_BAD_JSON: [502, "教务系统返回了非 JSON 内容"],
  EDU_NO_SEMESTER: [502, "未取到学年学期信息"],
  EDU_UPSTREAM: [502, "教务系统课表接口异常"],
};

/** 日志脱敏：抹掉 32 位十六进制（MD5/令牌）与键值形式的凭据 */
function redact(s) {
  return String(s == null ? "" : s)
    .replace(/\b[0-9a-fA-F]{32}\b/g, "[已脱敏]")
    .replace(/(token|password|pwd|密码)\s*[:=]\s*\S+/gi, "$1:[已脱敏]")
    .slice(0, 200);
}

/** 凭据在请求体里，所以只看本次请求是否走 HTTPS（由 Nginx 写入的 X-Forwarded-Proto 判定，
    Node 只监听本机，客户端无法伪造）。不再耦合 PUBLIC_BASE_URL：已开 SSL 但规范地址仍是
    http 的过渡期不应被误拦，而纯 http 访问依然会被拒绝。 */
function httpsOk(req) {
  if (!config.edu.requireHttps) return true;
  const proto = String(req.headers["x-forwarded-proto"] || req.protocol || "")
    .split(",")[0].trim().toLowerCase();
  return proto === "https";
}

/** 内存限流：每用户窗口次数 + 连续失败冷却 + 全局并发上限
    既防止把本服务变成教务系统的撞库代理，也避免把学生账号锁死。 */
function createGuard(cfg) {
  const users = new Map();
  let running = 0;

  const entry = (openId) => {
    let e = users.get(openId);
    if (!e) { e = { hits: [], fails: 0, cooldownUntil: 0 }; users.set(openId, e); }
    return e;
  };
  const prune = (e, now) => {
    const cut = now - cfg.windowMs;
    while (e.hits.length && e.hits[0] <= cut) e.hits.shift();
  };

  return {
    take(openId) {
      const now = Date.now();
      if (users.size > 5000) {
        for (const [k, v] of users) {
          prune(v, now);
          if (!v.hits.length && v.cooldownUntil <= now) users.delete(k);
        }
      }
      const e = entry(openId);
      prune(e, now);
      if (e.cooldownUntil > now) {
        return { ok: false, status: 429, error: `登录失败次数过多，请 ${Math.ceil((e.cooldownUntil - now) / 60000)} 分钟后再试` };
      }
      if (e.hits.length >= cfg.importPerWindow) {
        return { ok: false, status: 429, error: `导入过于频繁，请 ${Math.ceil((cfg.windowMs - (now - e.hits[0])) / 60000)} 分钟后再试` };
      }
      if (running >= cfg.maxConcurrent) return { ok: false, status: 429, error: "教务导入排队中，请稍后再试" };
      e.hits.push(now);
      running += 1;
      return { ok: true };
    },
    release(openId, failed) {
      running = Math.max(0, running - 1);
      const e = entry(openId);
      if (!failed) { e.fails = 0; return; }
      e.fails += 1;
      if (e.fails >= cfg.maxFails) {
        e.cooldownUntil = Date.now() + cfg.cooldownMs;
        e.fails = 0;
        e.hits = [];
      }
    },
  };
}

function publicImport(r) {
  return {
    id: Number(r.id),
    xn: r.xn,
    xq: r.xq,
    semester: r.semester,
    courseCount: Number(r.course_count) || 0,
    totalWeeks: Number(r.total_weeks) || 0,
    classStart: r.class_start || "",
    status: r.status || "ok",
    error: r.error || "",
    createdAt: Number(r.created_at) || 0,
  };
}

function register(app, { edu }) {
  const guard = createGuard(config.edu);

  app.post("/api/edu/import", async (req, reply) => {
    const cur = await app.authenticate(req, reply);
    if (!cur) return;
    if (!httpsOk(req)) return reply.code(403).send({ ok: false, error: "导入必须在 HTTPS 下进行" });

    const body = req.body || {};
    const username = String(body.username || "").trim();
    const passwordHash = String(body.password || "").trim().toUpperCase();
    const deviceId = String(body.deviceId || "").trim().slice(0, 40);
    const xn = String(body.xn || "").trim().slice(0, 16);
    const xq = String(body.xq || "").trim().slice(0, 4);
    const verificationCode = String(body.verificationCode || "").trim().slice(0, 16);
    const uuid = String(body.uuid || "").trim().slice(0, 64);

    if (!USER_RE.test(username)) return reply.code(400).send({ ok: false, error: "学号格式不正确" });
    if (!MD5_RE.test(passwordHash)) return reply.code(400).send({ ok: false, error: "密码摘要格式不正确（需 32 位大写 MD5）" });

    const g = guard.take(cur.user.open_id);
    if (!g.ok) return reply.code(g.status).send({ ok: false, error: g.error });

    try {
      const result = await edu.importTimetable({ username, passwordHash, deviceId, xn, xq, verificationCode, uuid });
      guard.release(cur.user.open_id, false);
      const id = await db().addEduImport({
        openId: cur.user.open_id,
        xn: result.xn,
        xq: result.xq,
        semester: result.semester,
        courseCount: result.stats.courseCount,
        totalWeeks: result.totalWeeks,
        classStart: result.classStart,
        payloadJson: JSON.stringify(result.schedule),
        status: result.stats.failedWeeks.length ? "partial" : "ok",
        error: "",
        createdAt: Date.now(),
      });
      await db().addLog({
        openId: cur.user.open_id, jobKey: "edu-import", ok: true, code: 0,
        msg: `${result.semester} ${result.stats.courseCount} 门课程`,
      });
      return {
        ok: true,
        id,
        schedule: result.schedule,
        meta: {
          semester: result.semester,
          xn: result.xn,
          xq: result.xq,
          classStart: result.classStart,
          totalWeeks: result.totalWeeks,
          stats: result.stats,
          warnings: result.warnings,
          user: result.user,
        },
      };
    } catch (e) {
      guard.release(cur.user.open_id, e.code === "EDU_LOGIN_FAILED");
      const [status, message] = ERROR_MAP[e.code] || [502, "教务导入失败"];
      await db().addLog({
        openId: cur.user.open_id, jobKey: "edu-import", ok: false, code: -1,
        msg: redact(`${e.code || ""} ${e.message || ""}`),
      });
      if (e.code === "EDU_CAPTCHA_REQUIRED") {
        return reply.code(status).send({ ok: false, error: message, captcha: e.captcha || null });
      }
      return reply.code(status).send({ ok: false, error: message });
    }
  });

  /** 导入历史：云端备份，换设备登录飞书后可重新应用 */
  app.get("/api/edu/imports", async (req, reply) => {
    const cur = await app.authenticate(req, reply);
    if (!cur) return;
    const limit = Math.min(20, Math.max(1, Number(req.query?.limit) || 5));
    const rows = await db().listEduImports(cur.user.open_id, limit);
    return { ok: true, imports: rows.map(publicImport) };
  });

  app.get("/api/edu/imports/:id", async (req, reply) => {
    const cur = await app.authenticate(req, reply);
    if (!cur) return;
    const id = Number(req.params?.id);
    if (!Number.isInteger(id) || id <= 0) return reply.code(400).send({ ok: false, error: "参数不合法" });
    const row = await db().getEduImport(cur.user.open_id, id);
    if (!row) return reply.code(404).send({ ok: false, error: "记录不存在" });
    let schedule = null;
    try { schedule = row.payload_json ? JSON.parse(row.payload_json) : null; } catch { schedule = null; }
    return { ok: true, import: publicImport(row), schedule };
  });

  app.delete("/api/edu/imports/:id", async (req, reply) => {
    const cur = await app.authenticate(req, reply);
    if (!cur) return;
    const id = Number(req.params?.id);
    if (!Number.isInteger(id) || id <= 0) return reply.code(400).send({ ok: false, error: "参数不合法" });
    await db().deleteEduImport(cur.user.open_id, id);
    return { ok: true };
  });
}

module.exports = { register, redact, createGuard };
