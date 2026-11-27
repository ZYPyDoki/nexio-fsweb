"use strict";
/* 真机连通性自检（不打扰任何用户）：
     node scripts/live-check.js                令牌 + 机器人身份 + 授权端点可达性
     node scripts/live-check.js ou_xxx         额外给该 open_id 发一张测试卡片
   读取 .env 或环境变量中的 FEISHU_APP_ID / FEISHU_APP_SECRET */
const { config } = require("../src/config");
const feishu = require("../src/feishu/client");
const { buildTestCard } = require("../src/feishu/card");

async function main() {
  if (!config.feishu.appId || !config.feishu.appSecret) {
    console.error("缺少 FEISHU_APP_ID / FEISHU_APP_SECRET，请先配置 .env");
    process.exit(1);
  }
  const client = feishu.create();
  const report = [];

  // 1. tenant_access_token
  try {
    const t = await client.tenantToken();
    report.push(["获取 tenant_access_token", "OK", `长度 ${t.length}`]);
  } catch (e) {
    report.push(["获取 tenant_access_token", "FAIL", e.message]);
    print(report); process.exit(1);
  }

  // 2. 机器人身份（确认已开启机器人能力且应用可用）
  try {
    const bot = await client.botInfo();
    report.push(["机器人身份", "OK", `${bot.app_name} · ${bot.open_id}`]);
  } catch (e) {
    report.push(["机器人身份", "FAIL", e.message]);
  }

  // 3. 授权令牌端点可达性（用假 code，预期返回业务错误而不是网络错误）
  try {
    const r = await client.raw(`${config.feishu.accountsBase}/oauth/v3/token`, {
      method: "POST",
      body: { grant_type: "authorization_code", client_id: config.feishu.appId, client_secret: config.feishu.appSecret, code: "live-check-invalid-code" },
    });
    const code = r.json?.code;
    const reachable = r.status === 200 || (code !== undefined);
    report.push(["授权换令牌端点", reachable ? "OK" : "FAIL", `HTTP ${r.status} · code=${code}（假 code 预期报错）`]);
  } catch (e) {
    report.push(["授权换令牌端点", "FAIL", e.message]);
  }

  // 4. 可选：给指定用户发测试卡片
  const target = process.argv[2];
  if (target) {
    try {
      const res = await client.sendMessage({
        openId: target,
        msgType: "interactive",
        content: buildTestCard({ appUrl: config.publicBaseUrl, userName: "", leadMinutes: config.reminder.leadMinutes }),
        uuid: `livecheck-${Date.now()}`.slice(0, 50),
      });
      report.push(["发送测试卡片", "OK", res.messageId]);
    } catch (e) {
      report.push(["发送测试卡片", "FAIL", `${e.code || ""} ${e.message}`]);
    }
  } else {
    report.push(["发送测试卡片", "SKIP", "传入 open_id 可实测：node scripts/live-check.js ou_xxx"]);
  }

  print(report);
  process.exit(report.some((r) => r[1] === "FAIL") ? 1 : 0);
}

function print(rows) {
  console.log("\n真机自检结果");
  for (const [name, status, detail] of rows) {
    console.log(`  ${status.padEnd(4)} ${name.padEnd(24)} ${detail}`);
  }
  console.log("");
}

main().catch((e) => { console.error(e); process.exit(1); });
