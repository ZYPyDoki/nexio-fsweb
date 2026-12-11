"use strict";
const path = require("node:path");
const fs = require("node:fs");
const Fastify = require("fastify");
const cookie = require("@fastify/cookie");
const fastifyStatic = require("@fastify/static");
const cron = require("node-cron");

const { config, validate } = require("./config");
const dbmod = require("./db");
const session = require("./session");
const feishuClient = require("./feishu/client");
const authlib = require("./feishu/auth");
const schedulerMod = require("./scheduler");
const { RateLimiter } = require("./ratelimit");

async function buildApp(opts = {}) {
  const errs = validate();
  if (errs.length && !opts.skipValidate) {
    throw new Error(`配置不完整：\n  - ${errs.join("\n  - ")}`);
  }

  await dbmod.init();

  const client = opts.client || feishuClient.create();
  const auth = opts.auth || authlib.create(client);
  const limiter = opts.limiter || new RateLimiter(config.limit);
  const appUrl = () => opts.appUrl || config.publicBaseUrl || "";
  const scheduler = opts.scheduler || schedulerMod.create({ client, limiter, appUrl, logger: opts.logger || console });
  const edu = opts.edu || require("./edu").create();

  const app = Fastify({
    logger: opts.logger === false ? false : { level: process.env.LOG_LEVEL || "info" },
    trustProxy: config.trustProxy,
    bodyLimit: 4 * 1024 * 1024,
  });

  await app.register(cookie, { secret: config.session.secret });

  // 容忍空 body 的 JSON 请求（如 POST /api/reminder/test、/api/auth/logout 无请求体）
  app.addContentTypeParser("application/json", { parseAs: "string" }, (req, body, done) => {
    if (!body) return done(null, {});
    try { done(null, JSON.parse(body)); } catch (e) { e.statusCode = 400; done(e); }
  });

  app.decorate("authenticate", async function (req, reply) {
    const cur = await session.currentUser(req);
    if (!cur) {
      reply.code(401).send({ ok: false, error: "未登录" });
      return null;
    }
    return cur;
  });

  // 简单 CSRF 防护：写操作必须带自定义头（配合 SameSite=Lax Cookie）
  app.addHook("preHandler", async (req, reply) => {
    if (!req.url.startsWith("/api/")) return;
    if (["GET", "HEAD", "OPTIONS"].includes(req.method)) return;
    if (req.headers["x-requested-with"] !== "nexio") {
      reply.code(403).send({ ok: false, error: "缺少 X-Requested-With 头" });
    }
  });

  app.get("/healthz", async () => ({ ok: true, ts: Date.now(), driver: dbmod.db().driver }));

  require("./routes/auth").register(app, { client, auth, scheduler });
  require("./routes/data").register(app, { client, scheduler, appUrl });
  require("./routes/edu").register(app, { edu });
  require("./routes/admin").register(app, { scheduler, client });

  const staticDir = opts.staticDir || config.staticDir;
  const indexPath = path.join(staticDir, "index.html");
  if (fs.existsSync(staticDir)) {
    // 注入同源标记：前端据此判断「本页由后端托管」，独立版因此不会发出任何探测请求
    let cached = null;
    let cachedMtime = 0;
    const serveIndex = (reply) => {
      if (!fs.existsSync(indexPath)) return reply.code(404).send("前端产物缺失，请把 Nexio课程表-Web.html 复制为 server/public/index.html");
      const mtime = fs.statSync(indexPath).mtimeMs;
      if (!cached || mtime !== cachedMtime) {
        const marker = `<script>window.__NEXIO_SERVER__=${JSON.stringify({ appId: config.feishu.appId, appUrl: appUrl() })};</script>`;
        const html = fs.readFileSync(indexPath, "utf8");
        cached = html.includes("</head>") ? html.replace("</head>", `${marker}</head>`) : marker + html;
        cachedMtime = mtime;
      }
      return reply.type("text/html; charset=utf-8").header("Cache-Control", "no-cache").send(cached);
    };
    await app.register(fastifyStatic, { root: staticDir, prefix: "/", index: false });
    app.get("/", (req, reply) => serveIndex(reply));
    app.setNotFoundHandler((req, reply) => {
      if (req.url.startsWith("/api/")) return reply.code(404).send({ ok: false, error: "接口不存在" });
      return serveIndex(reply);
    });
  }

  app.decorate("nexio", { client, auth, scheduler, limiter, config, edu });
  app.addHook("onClose", async () => { await dbmod.close(); });
  return app;
}

async function main() {
  const app = await buildApp();
  const { scheduler } = app.nexio;

  await app.listen({ port: config.port, host: config.host });
  app.log.info(`Nexio 后端已启动 http://${config.host}:${config.port} · DB=${dbmod.db().driver} · TZ=${process.env.TZ}`);

  // 启动即物化一次，保证重启后不丢提醒
  scheduler.planAll().then((n) => app.log.info(`启动物化提醒任务 ${n} 条`)).catch((e) => app.log.error(e));

  const tasks = [];
  tasks.push(cron.schedule(config.reminder.tickCron, () => {
    scheduler.tick().catch((e) => app.log.error({ err: e.message }, "tick 失败"));
  }));
  tasks.push(cron.schedule(config.reminder.planCron, () => {
    scheduler.planAll().catch((e) => app.log.error({ err: e.message }, "plan 失败"));
  }));
  tasks.push(cron.schedule(config.reminder.purgeCron, () => {
    scheduler.purge().catch((e) => app.log.error({ err: e.message }, "purge 失败"));
  }));

  const shutdown = async (sig) => {
    app.log.info(`收到 ${sig}，正在退出`);
    for (const t of tasks) t.stop();
    await app.close();
    process.exit(0);
  };
  process.on("SIGTERM", () => shutdown("SIGTERM"));
  process.on("SIGINT", () => shutdown("SIGINT"));
}

if (require.main === module) {
  main().catch((e) => { console.error(e.message); process.exit(1); });
}

module.exports = { buildApp, main };
