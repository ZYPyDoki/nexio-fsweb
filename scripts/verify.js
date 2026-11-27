"use strict";
/* 部署验收：对真实域名走一遍外部可达性、OAuth 回调、机器人权限、数据库。
   每项只回答「过 / 没过」，没过就给出下一步做什么。
   退出码 = 失败项数（0 表示可以正式发给同事用）。 */
const fs = require("node:fs");
const path = require("node:path");
const tls = require("node:tls");

const root = path.resolve(__dirname, "..");
let fails = 0;
const pass = (m) => console.log(`  \x1b[32m✓\x1b[0m ${m}`);
const fail = (m, fix) => { fails++; console.log(`  \x1b[31m✗\x1b[0m ${m}${fix ? `\n      → ${fix}` : ""}`); };
const note = (m) => console.log(`  \x1b[33m·\x1b[0m ${m}`);

const UA = "nexio-verify/1.0";

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** 网络抖动很常见（尤其反代刚起），失败重试两次再判死 */
async function getJson(url, ms = 10000, tries = 3) {
  let lastErr = null;
  for (let i = 0; i < tries; i++) {
    try {
      return await fetch(url, { headers: { "User-Agent": UA }, redirect: "manual", signal: AbortSignal.timeout(ms) });
    } catch (e) {
      lastErr = e;
      if (i < tries - 1) await sleep(800);
    }
  }
  throw lastErr;
}

/** 502/503 几乎都是「反代在、后端没起」，别让用户去查页面标记 */
async function explainStatus(r) {
  if (r.status !== 502 && r.status !== 503) return `HTTP ${r.status}`;
  let body = "";
  try { body = (await r.clone().text()).slice(0, 120); } catch { /* ignore */ }
  if (/upstream|connect error|reset before headers|Bad Gateway/i.test(body)) {
    return `HTTP ${r.status}：反向代理后面没有服务（上游未就绪）`;
  }
  return `HTTP ${r.status}`;
}

function daysLeft(hostname, port = 443) {
  return new Promise((resolve) => {
    const s = tls.connect({ host: hostname, port, servername: hostname, rejectUnauthorized: false, timeout: 8000 }, () => {
      const cert = s.getPeerCertificate();
      const valid = s.authorized;
      const end = cert && cert.valid_to ? new Date(cert.valid_to) : null;
      const san = (cert && cert.subjectaltname) || "";
      const cn = cert && cert.subject && cert.subject.CN;
      // 证书必须真的签给这个域名，否则「能连上」只是连到了别的站点
      const matches = san.includes(`DNS:${hostname}`) || cn === hostname;
      s.end();
      resolve({ valid, end, san, matches, days: end ? Math.floor((end - Date.now()) / 86400000) : null });
    });
    s.on("error", () => resolve({ valid: false, end: null, days: null }));
    s.on("timeout", () => { s.destroy(); resolve({ valid: false, end: null, days: null }); });
  });
}

async function main() {
  const { config, validate } = require("../src/config");
  const base = String(config.publicBaseUrl || "").replace(/\/+$/, "");
  const callback = `${base}/api/auth/oauth/callback`;

  console.log("\x1b[1mNexio 部署验收\x1b[0m");
  note(`对外地址 ${base || "（未配置）"}`);
  note(`回调地址 ${callback}`);

  const errs = validate();
  if (errs.length) fail("配置有误：" + errs.join("；"), "bash install.sh");
  if (!base) { fail("PUBLIC_BASE_URL 未配置", "bash install.sh 或写进 .env 后重启"); return finish(); }
  let baseUrl = null;
  try { baseUrl = new URL(base); } catch { /* 下面统一报错 */ }
  if (!baseUrl) { fail(`PUBLIC_BASE_URL 不是合法地址：${base}`, "写成 https://域名 或 http://域名"); return finish(); }
  const isHttps = baseUrl.protocol === "https:";
  const host = baseUrl.hostname;
  if (!isHttps) {
    note("当前是 http：跳过了证书校验；飞书回调 URL 也要填 http，若平台拒绝就开 SSL 后换 https");
  }

  // 1. 数据库
  try {
    const dbmod = require("../src/db");
    await dbmod.init();
    const d = dbmod.db();
    const users = await d.countUsers();
    const jobs = await d.jobStats();
    pass(`数据库可用（${d.driver}）· 用户 ${users} · 待发 ${jobs.pending} · 已发 ${jobs.sent}`);
    if (users === 0) note("还没有人登录过");
    if (jobs.dead > 0) note(`有 ${jobs.dead} 条推送重试耗尽，检查机器人权限与可用范围`);
    await dbmod.close();
  } catch (e) { fail("数据库连不上：" + e.message, "bash nexio.sh doctor"); }

  // 2. 本机服务
  try {
    const r = await getJson(`http://127.0.0.1:${config.port}/healthz`, 4000);
    if (r.ok) pass("本机服务在跑"); else fail(`本机服务返回 ${r.status}`, "bash nexio.sh logs");
  } catch { fail(`本机 ${config.port} 端口无响应`, "在宝塔 Node 项目里启动，或 bash nexio.sh start"); }

  // 3. 域名 HTTPS + 证书
  let reachable = false;
  try {
    const r = await getJson(`${base}/healthz`, 12000);
    if (r.ok) { reachable = true; pass(`域名${isHttps ? " HTTPS" : ""}可达，健康检查正常`); }
    else {
      const why = await explainStatus(r);
      fail(`域名可达但服务异常（${why}）`,
        /上游未就绪/.test(why)
          ? "Nginx/反代已生效，但后端没起来：确认宝塔 Node 项目在运行，且反代指向 127.0.0.1:" + config.port
          : "看 bash nexio.sh logs 确认服务是否正常启动");
    }
  } catch (e) {
    const cause = (e.cause && (e.cause.code || e.cause.message)) || e.message;
    fail(`域名${isHttps ? " HTTPS" : ""}连不上（${cause}）`,
      isHttps ? "确认域名解析到本机公网 IP、443 未被占用、证书已申请"
              : "确认域名解析到本机公网 IP、80 未被占用、面板站点已绑定该域名");
  }

  if (isHttps) {
    const certPort = Number(baseUrl.port) || 443;
    const cert = await daysLeft(host, certPort);
    if (cert.days === null) fail("取不到证书信息", "在站点 SSL 里申请证书，确认 443 可连");
    else if (cert.days < 0) fail(`证书已过期（${cert.end ? cert.end.toISOString().slice(0, 10) : "?"}）`, "重新申请证书");
    else if (!cert.matches) fail(`证书签给了 ${cert.san || "其他域名"}，不是 ${host}`, "证书域名与访问域名不一致，浏览器会告警；重新申请包含该域名的证书");
    else if (cert.days < 14) note(`证书仅剩 ${cert.days} 天（签给 ${host}），确认自动续签已开启`);
    else pass(`证书有效且域名匹配，剩余 ${cert.days} 天${cert.valid ? "" : "（链不完整，部分客户端会告警）"}`);
  } else {
    const local = /^(127\.0\.0\.1|localhost)$/.test(host);
    note(local ? "http 模式：跳过证书校验（本机开发属正常）"
               : `http 模式：没有证书可校验；上线建议 bash nexio.sh domain https://${host}`);
  }

  // 4. 页面由后端托管（否则登录 Cookie 不生效）
  try {
    const r = await getJson(`${base}/`, 12000);
    if (!r.ok) {
      fail(`取首页失败（${await explainStatus(r)}）`,
        "反代后面没有本服务：确认 Node 项目在运行，且站点反代目标是 127.0.0.1:" + config.port);
      throw new Error("skip-marker");
    }
    const html = await r.text();
    const m = html.match(/__NEXIO_SERVER__=(\{[^}]*\})/);
    if (!m) fail("页面里没有后端标记：访问到的不是本服务托管的页面", "确认反代指向本服务，而不是别的静态站点");
    else {
      let marker = {};
      try { marker = JSON.parse(m[1]); } catch { /* ignore */ }
      const appUrl = String(marker.appUrl || "").replace(/\/+$/, "");
      if (appUrl === base) pass("页面由本服务托管，且对外地址一致");
      else fail(`页面标记的地址是 ${appUrl || "(空)"}，与配置 ${base} 不一致`, "改 .env 的 PUBLIC_BASE_URL 使其与实际访问域名一致，然后重启");
      if (marker.appId && marker.appId !== config.feishu.appId) note(`页面应用 ID 为 ${marker.appId}，与 .env 的 ${config.feishu.appId} 不同`);
    }
  } catch (e) {
    if (e.message !== "skip-marker") fail("取不到首页：" + e.message, "先确认域名可达");
  }

  // 5. OAuth 跳转是否指向飞书且回调地址正确
  try {
    const r = await getJson(`${base}/api/auth/oauth/start`, 12000);
    const loc = r.headers.get("location") || "";
    if (!r.ok && !loc) fail(`授权入口不可用（${await explainStatus(r)}）`, "反代后面没有服务；确认 Node 项目在运行"); 
    else if (!loc) fail("授权入口没有跳转", "检查服务日志，确认 COOKIE 与 CSRF 配置正常");
    else {
      let u = null;
      try { u = new URL(loc); } catch { /* ignore */ }
      if (!u) fail("跳转地址无法解析：" + loc.slice(0, 80), "看 bash nexio.sh logs");
      else if (!/accounts\.feishu\.cn$/.test(u.hostname)) fail(`跳转到了 ${u.hostname}，不是飞书授权页`, "核对 .env 的 FEISHU_APP_ID");
      else {
        const ru = u.searchParams.get("redirect_uri") || "";
        if (ru === callback) pass("授权跳转正常，回调地址与配置一致");
        else fail(`跳转里的 redirect_uri 是 ${ru || "(空)"}，与期望的 ${callback} 不一致`, "两者必须逐字一致，否则飞书会报 redirect_uri 不匹配");
      }
    }
  } catch (e) { fail("授权入口不可达：" + e.message, "先确认域名可达"); }

  // 6. 机器人权限
  try {
    const feishu = require("../src/feishu/client");
    const client = feishu.create();
    const info = await client.botInfo();
    const name = (info && (info.app_name || info.appName)) || "?";
    pass(`机器人「${name}」令牌正常，可发消息`);
    note("机器人能否发给某个人，取决于该用户是否在应用可用范围内");
  } catch (e) { fail("飞书连接失败：" + e.message, "核对 App ID / App Secret，确认权限 im:message 已开通并已发布版本"); }

  // 7. 管理员
  if (!config.adminOpenIds.length) {
    note("管理员名单为空（无人可看服务状态）：bash nexio.sh whoami 取 open_id 后填 ADMIN_OPEN_IDS");
  } else pass(`管理员 ${config.adminOpenIds.length} 人`);

  finish();
}

function finish() {
  if (fails === 0) {
    console.log("\n\x1b[32m\x1b[1m全部通过 —— 可以正式发给同事了\x1b[0m");
    console.log("接下来：飞书里打开应用 → 云端同步 → 上传课表 → 打开提醒 → 发送测试卡片");
  } else {
    console.log(`\n\x1b[31m\x1b[1m${fails} 项待处理\x1b[0m（按上面的 → 逐条处理，改完重跑 bash nexio.sh verify）`);
  }
  process.exit(fails ? 1 : 0);
}

main().catch((e) => { console.error("验收脚本异常：" + e.message); process.exit(1); });
