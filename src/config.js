"use strict";
/* 配置：全部来自环境变量，代码里不写任何密钥 */
const path = require("node:path");
const fs = require("node:fs");

// 轻量 .env 加载（不引第三方依赖；已存在的环境变量优先，便于 PM2 覆盖）
(function loadDotEnv() {
  const file = path.resolve(__dirname, "..", ".env");
  if (!fs.existsSync(file)) return;
  for (const line of fs.readFileSync(file, "utf8").split("\n")) {
    const t = line.trim();
    if (!t || t.startsWith("#")) continue;
    const i = t.indexOf("=");
    if (i <= 0) continue;
    const k = t.slice(0, i).trim();
    let v = t.slice(i + 1).trim();
    if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1);
    if (process.env[k] === undefined) process.env[k] = v;
  }
})();

function bool(v, def = false) {
  if (v === undefined || v === "") return def;
  return /^(1|true|yes|on)$/i.test(String(v));
}
function int(v, def) {
  const n = Number(v);
  return Number.isFinite(n) ? Math.trunc(n) : def;
}

// 时区必须在任何 Date 使用之前固定，否则排课与提醒会整体偏移。
// 这里强制东八区，不沿用服务器环境里的 TZ——服务器常被设成 UTC，
// 若沿用会让所有课前提醒偏 8 小时。教学课表本身就是按东八区排的。
process.env.TZ = "Asia/Shanghai";

const root = path.resolve(__dirname, "..");

const config = {
  root,
  env: process.env.NODE_ENV || "production",
  port: int(process.env.PORT, 3000),
  host: process.env.HOST || "127.0.0.1",
  publicBaseUrl: (process.env.PUBLIC_BASE_URL || "").replace(/\/+$/, ""),

  feishu: {
    appId: process.env.FEISHU_APP_ID || "",
    appSecret: process.env.FEISHU_APP_SECRET || "",
    apiBase: (process.env.FEISHU_API_BASE || "https://open.feishu.cn").replace(/\/+$/, ""),
    accountsBase: (process.env.FEISHU_ACCOUNTS_BASE || "https://accounts.feishu.cn").replace(/\/+$/, ""),
    // v3 拿不到时自动回落到旧版 internal 接口
    tokenFallback: bool(process.env.FEISHU_TOKEN_FALLBACK, true),
    oauthScope: process.env.OAUTH_SCOPE || "",
    pkce: bool(process.env.OAUTH_PKCE, true),
    timeoutMs: int(process.env.FEISHU_TIMEOUT_MS, 15000),
  },

  session: {
    secret: process.env.SESSION_SECRET || "",
    cookieName: process.env.COOKIE_NAME || "nexio_sid",
    ttlDays: int(process.env.SESSION_TTL_DAYS, 30),
  },

  db: {
    driver: (process.env.DB_DRIVER || "mysql").toLowerCase(),
    sqlitePath: process.env.SQLITE_PATH || path.join(root, "data", "nexio.sqlite"),
    mysql: {
      host: process.env.MYSQL_HOST || "127.0.0.1",
      port: int(process.env.MYSQL_PORT, 3306),
      user: process.env.MYSQL_USER || "nexio",
      password: process.env.MYSQL_PASSWORD || "",
      database: process.env.MYSQL_DATABASE || "nexio",
      connectionLimit: int(process.env.MYSQL_POOL, 8),
    },
  },

  reminder: {
    leadMinutes: int(process.env.REMINDER_LEAD_MINUTES, 5),
    horizonHours: int(process.env.REMINDER_HORIZON_HOURS, 48),
    graceMinutes: int(process.env.REMINDER_GRACE_MINUTES, 10),
    maxAttempts: int(process.env.REMINDER_MAX_ATTEMPTS, 5),
    allSchedules: bool(process.env.REMINDER_ALL_SCHEDULES, false),
    planCron: process.env.REMINDER_PLAN_CRON || "*/10 * * * *",
    tickCron: process.env.REMINDER_TICK_CRON || "* * * * *",
    purgeCron: process.env.REMINDER_PURGE_CRON || "20 3 * * *",
    keepDays: int(process.env.REMINDER_KEEP_DAYS, 14),
    batchSize: int(process.env.REMINDER_BATCH_SIZE, 500),
  },

  limit: {
    // 飞书发消息接口整体 50 次/秒、同一用户 5 QPS，留出余量
    globalQps: int(process.env.SEND_QPS_GLOBAL, 40),
    perUserQps: int(process.env.SEND_QPS_PER_USER, 4),
  },

  // 强智教务导入：接口地址、超时、节流与防锁号参数（学校改地址只改 EDU_BASE_URL）
  edu: {
    baseUrl: (process.env.EDU_BASE_URL || "https://zhxy.gzgmzyxy.cn").replace(/\/+$/, ""),
    timeoutMs: int(process.env.EDU_TIMEOUT_MS, 10000),
    loginTimeoutMs: int(process.env.EDU_LOGIN_TIMEOUT_MS, 5000),
    maxWeeks: int(process.env.EDU_MAX_WEEKS, 30),
    concurrency: int(process.env.EDU_CONCURRENCY, 3),
    gapMs: int(process.env.EDU_GAP_MS, 200),
    importPerWindow: int(process.env.EDU_IMPORT_PER_WINDOW, 3),
    windowMs: int(process.env.EDU_WINDOW_MS, 600000),
    maxFails: int(process.env.EDU_MAX_FAILS, 5),
    cooldownMs: int(process.env.EDU_COOLDOWN_MS, 1800000),
    maxConcurrent: int(process.env.EDU_MAX_CONCURRENT, 2),
    requireHttps: bool(process.env.EDU_REQUIRE_HTTPS, true),
  },

  adminOpenIds: (process.env.ADMIN_OPEN_IDS || "").split(",").map((s) => s.trim()).filter(Boolean),
  staticDir: process.env.STATIC_DIR || path.join(root, "public"),
  trustProxy: bool(process.env.TRUST_PROXY, true),
};

function validate() {
  const errs = [];
  if (!config.feishu.appId) errs.push("FEISHU_APP_ID 未配置");
  if (!config.feishu.appSecret) errs.push("FEISHU_APP_SECRET 未配置");
  if (!config.session.secret || config.session.secret.length < 24) {
    errs.push("SESSION_SECRET 未配置或过短（至少 24 字符，建议 openssl rand -hex 32）");
  }
  if (!["mysql", "sqlite"].includes(config.db.driver)) errs.push("DB_DRIVER 只能是 mysql 或 sqlite");
  if (config.db.driver === "mysql" && !config.db.mysql.password) errs.push("MYSQL_PASSWORD 未配置");
  if (config.reminder.leadMinutes < 1 || config.reminder.leadMinutes > 60) errs.push("REMINDER_LEAD_MINUTES 需在 1–60");
  return errs;
}

module.exports = { config, validate };
