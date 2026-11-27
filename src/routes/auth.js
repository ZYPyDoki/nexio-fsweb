"use strict";
/* 登录相关路由：飞书内免登 + 浏览器 OAuth 授权码 */
const { config } = require("../config");
const session = require("../session");
const { db } = require("../db");
const authlib = require("../feishu/auth");

const OAUTH_STATE_COOKIE = "nexio_oauth";

function register(app, { client, auth, scheduler }) {
  const oauth = auth || authlib.create(client);

  app.get("/api/auth/config", async () => ({
    ok: true,
    appId: config.feishu.appId,
    publicBaseUrl: config.publicBaseUrl,
    // 前端据此决定：飞书客户端内走免登，外部浏览器走授权跳转
    modes: ["feishu-code", "oauth"],
    leadMinutes: config.reminder.leadMinutes,
  }));

  /** 飞书客户端内免登：前端 tt.requestAuthCode 拿 code 后 POST 过来 */
  app.post("/api/auth/feishu-code", async (req, reply) => {
    const code = String(req.body?.code || "").trim();
    if (!code) return reply.code(400).send({ ok: false, error: "缺少 code" });
    try {
      const { identity } = await oauth.loginWithCode(code);
      const user = await db().upsertUser(identity);
      await session.issue(reply, user.open_id);
      return { ok: true, user: publicUser(user) };
    } catch (e) {
      req.log.warn({ err: e.message }, "免登失败");
      return reply.code(401).send({ ok: false, error: e.message, code: e.code });
    }
  });

  /** 浏览器授权登录：跳转到飞书授权页 */
  app.get("/api/auth/oauth/start", async (req, reply) => {
    const state = authlib.newState();
    const verifier = config.feishu.pkce ? authlib.newVerifier() : "";
    const back = safeReturnTo(req.query?.returnTo);
    const payload = Buffer.from(JSON.stringify({ state, verifier, back })).toString("base64url");
    reply.setCookie(OAUTH_STATE_COOKIE, payload, {
      path: "/", httpOnly: true, sameSite: "lax",
      secure: /^https:\/\//i.test(config.publicBaseUrl), maxAge: 600,
    });
    return reply.redirect(oauth.authorizeUrl({ state, verifier }));
  });

  /** 授权回调 */
  app.get("/api/auth/oauth/callback", async (req, reply) => {
    const { code, state, error } = req.query || {};
    const raw = req.cookies?.[OAUTH_STATE_COOKIE];
    reply.clearCookie(OAUTH_STATE_COOKIE, { path: "/" });
    if (error) return reply.redirect(`/?login=denied`);
    if (!code || !raw) return reply.redirect(`/?login=failed`);
    let ctx;
    try { ctx = JSON.parse(Buffer.from(raw, "base64url").toString("utf8")); }
    catch { return reply.redirect(`/?login=failed`); }
    if (!ctx.state || ctx.state !== state) return reply.redirect(`/?login=state_mismatch`);
    try {
      const { identity } = await oauth.loginWithOauthCode(String(code), { verifier: ctx.verifier });
      const user = await db().upsertUser(identity);
      await session.issue(reply, user.open_id);
      if (user.reminder_enabled) scheduler.planForUser(user).catch(() => {});
      return reply.redirect(ctx.back || "/?login=ok");
    } catch (e) {
      req.log.warn({ err: e.message }, "授权登录失败");
      return reply.redirect(`/?login=error&msg=${encodeURIComponent(String(e.message).slice(0, 120))}`);
    }
  });

  app.post("/api/auth/logout", async (req, reply) => {
    await session.destroy(req, reply);
    return { ok: true };
  });
}

function safeReturnTo(v) {
  const s = String(v || "");
  return s.startsWith("/") && !s.startsWith("//") ? s : "/";
}

function publicUser(u) {
  return {
    openId: u.open_id,
    name: u.name || "",
    avatar: u.avatar || "",
    reminderEnabled: !!u.reminder_enabled,
    leadMinutes: Number(u.lead_minutes) || config.reminder.leadMinutes,
    stateVersion: Number(u.state_version) || 0,
    // 管理员只由 ADMIN_OPEN_IDS 名单授予；名单为空时无人有权限
    isAdmin: config.adminOpenIds.includes(u.open_id),
  };
}

module.exports = { register, publicUser, OAUTH_STATE_COOKIE };
