"use strict";
/* 体检：一条命令定位部署问题。退出码 = 失败项数（0 表示全绿）。 */
const fs = require("node:fs");
const path = require("node:path");

const root = path.resolve(__dirname, "..");
let fails = 0;
const ok = (m) => console.log(`  \x1b[32m✓\x1b[0m ${m}`);
const bad = (m, fix) => { fails++; console.log(`  \x1b[31m✗\x1b[0m ${m}${fix ? `\n      → ${fix}` : ""}`); };
const warn = (m) => console.log(`  \x1b[33m!\x1b[0m ${m}`);

async function main() {
  console.log("\x1b[1mNexio 体检\x1b[0m");

  // 运行环境
  const major = Number(process.versions.node.split(".")[0]);
  major >= 22 ? ok(`Node ${process.versions.node}`) : bad(`Node ${process.versions.node} 过低`, "宝塔 Node 版本装 v22 并设为默认");

  // 配置文件
  const envPath = path.join(root, ".env");
  if (!fs.existsSync(envPath)) { bad("缺少 .env", "运行 bash install.sh"); return finish(); }
  const mode = (fs.statSync(envPath).mode & 0o777).toString(8);
  mode === "600" ? ok(".env 权限 600") : warn(`.env 权限为 ${mode}，建议 chmod 600 .env`);

  const { config, validate } = require("../src/config");
  // config 会强制时区，这里校验的是加载后的实际生效值
  const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
  tz === "Asia/Shanghai" ? ok("生效时区 Asia/Shanghai") : bad(`生效时区为 ${tz}`, "确认 .env 里 TZ=Asia/Shanghai，且系统已安装 tzdata");
  const errs = validate();
  errs.length ? bad("配置校验：" + errs.join("；"), "运行 bash install.sh 重新生成") : ok("配置校验通过");
  const pub = config.publicBaseUrl || "";
  if (!pub) bad("PUBLIC_BASE_URL 未配置", "bash install.sh 或写成 https://域名");
  else if (!/^https?:\/\//.test(pub)) bad(`PUBLIC_BASE_URL 缺少协议：${pub}`, "写成 https://域名 或 http://域名");
  else if (/^http:\/\//.test(pub)) warn(`对外地址 ${pub}（http 模式：可用，但飞书回调若被拒就开 SSL）`);
  else ok(`对外地址 ${pub}`);

  // 前端产物
  const index = path.join(config.staticDir, "index.html");
  fs.existsSync(index) ? ok(`前端产物 ${(fs.statSync(index).size / 1024).toFixed(0)} KB`)
    : bad("public/index.html 缺失", "把 Nexio课程表-Web.html 复制为 public/index.html");

  // 数据库
  try {
    const dbmod = require("../src/db");
    await dbmod.init();
    const d = dbmod.db();
    const users = await d.countUsers();
    const jobs = await d.jobStats();
    ok(`数据库 ${d.driver} · 用户 ${users} · 待发 ${jobs.pending} 已发 ${jobs.sent} 失败 ${jobs.failed} 终止 ${jobs.dead}`);
    if (jobs.dead > 0) warn(`有 ${jobs.dead} 条推送重试 5 次仍失败，检查机器人权限与可用范围`);
    if (users === 0) warn("还没有人登录过；在飞书里打开应用即可自动登录");
    await dbmod.close();
  } catch (e) {
    bad("数据库打不开：" + e.message,
      config.db.driver === "mysql"
        ? `核对 MYSQL_USER / MYSQL_PASSWORD / MYSQL_DATABASE，并确认库的访问权限是「本地服务器」（当前 ${config.db.mysql.user}@${config.db.mysql.host}:${config.db.mysql.port}/${config.db.mysql.database}）`
        : "检查 data/ 目录是否对运行用户（www）可写");
  }

  // 本机服务
  const base = `http://127.0.0.1:${config.port}`;
  try {
    const r = await fetch(base + "/healthz", { signal: AbortSignal.timeout(4000) });
    const j = await r.json();
    j.ok ? ok(`服务在跑（${base}）`) : bad("健康检查返回异常", "bash nexio.sh logs");
  } catch { bad(`服务没在 ${base} 响应`, "宝塔 Node 项目里启动，或 bash nexio.sh start"); }

  // 对外可达（协议按 PUBLIC_BASE_URL）
  if (/^https?:\/\//.test(config.publicBaseUrl || "")) {
    const isHttps = /^https:\/\//.test(config.publicBaseUrl);
    try {
      const r = await fetch(config.publicBaseUrl + "/healthz", { signal: AbortSignal.timeout(8000) });
      r.ok ? ok(`域名${isHttps ? " HTTPS" : ""}可达`) : bad(`域名返回 ${r.status}`, "检查反代与证书，或反代目标端口是否与 .env 的 PORT 一致");
    } catch (e) {
      bad(`域名${isHttps ? " HTTPS" : ""}不可达：${e.message}`,
        isHttps ? "确认域名已解析、证书已申请、反代已生成" : "确认域名已解析、面板站点已绑定该域名、80 端口未被占用");
    }
  }

  // 飞书凭据
  try {
    const feishu = require("../src/feishu/client");
    const client = feishu.create();
    const info = await client.botInfo();
    ok(`飞书机器人「${(info && (info.app_name || info.appName)) || "?"}」令牌正常`);
  } catch (e) { bad("飞书连接失败：" + e.message, "核对 App ID / App Secret，确认服务器能访问 open.feishu.cn"); }

  finish();
}

function finish() {
  console.log(fails === 0 ? "\n\x1b[32m全部通过\x1b[0m" : `\n\x1b[31m${fails} 项需要处理\x1b[0m`);
  process.exit(fails ? 1 : 0);
}

main().catch((e) => { console.error(e); process.exit(1); });
