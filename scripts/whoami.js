"use strict";
/* 管理员名单助手：列出最近登录过的人，复制 open_id 填进 .env 的 ADMIN_OPEN_IDS。
   管理员权限只由名单授予，名单为空时无人可访问 /api/admin/*。

   用法：node scripts/whoami.js [条数]    （默认 20） */
const { config, validate } = require("../src/config");
const dbmod = require("../src/db");

const LIMIT = Math.min(50, Math.max(1, Number(process.argv[2]) || 20));

/** 按显示宽度补空格：中文/全角算 2 格，否则表格在终端里会错位 */
function pad(text, width) {
  const s = String(text == null ? "" : text);
  let w = 0;
  for (const ch of s) w += /[\u1100-\u115F\u2E80-\uA4CF\uAC00-\uD7A3\uF900-\uFAFF\uFE30-\uFE4F\uFF00-\uFF60\uFFE0-\uFFE6]/.test(ch) ? 2 : 1;
  return s + " ".repeat(Math.max(0, width - w));
}

function fmt(ms) {
  const d = new Date(Number(ms) || 0);
  const p = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

async function main() {
  const errs = validate();
  if (errs.length) {
    console.error("配置有误：\n  - " + errs.join("\n  - "));
    console.error("先跑 bash install.sh");
    process.exit(1);
  }
  await dbmod.init();
  const d = dbmod.db();

  const users = await d.listUsers(LIMIT, 0);
  if (!users.length) {
    console.log("还没有人登录过。");
    console.log("让需要当管理员的人先打开一次应用（飞书里打开、或用浏览器扫码登录），再跑这条命令。");
    await dbmod.close();
    return;
  }

  const admins = new Set(config.adminOpenIds);
  console.log(`最近登录的 ${users.length} 人（按最近活动排序）：\n`);
  console.log("  " + pad("open_id", 36) + pad("姓名", 12) + pad("课表", 6) + pad("提醒", 6) + pad("最近活动", 18) + "管理员");
  for (const u of users) {
    const hasState = Number(u.state_version) > 0 ? "有" : "无";
    const rem = Number(u.reminder_enabled) ? "开" : "关";
    console.log("  "
      + pad(u.open_id, 36)
      + pad(u.name || "-", 12)
      + pad(hasState, 6)
      + pad(rem, 6)
      + pad(fmt(u.updated_at), 18)
      + (admins.has(u.open_id) ? "✓" : ""));
  }

  const total = await d.countUsers();
  if (total > users.length) console.log(`\n（共 ${total} 人，仅显示最近 ${users.length} 人；可用 node scripts/whoami.js ${Math.min(50, total)} 看更多）`);

  console.log("\n当前管理员名单 ADMIN_OPEN_IDS: " + (config.adminOpenIds.length ? config.adminOpenIds.join(", ") : "（空，无人有管理员权限）"));
  if (!config.adminOpenIds.length) {
    console.log(`\n设置方法：把上面某人的 open_id 填进 .env 的 ADMIN_OPEN_IDS，然后 bash nexio.sh restart`);
    console.log(`  例：ADMIN_OPEN_IDS=${users[0].open_id}`);
  }
  await dbmod.close();
}

main().catch(async (e) => {
  console.error("读取失败：" + e.message);
  if (/ECONNREFUSED|ER_ACCESS|Access denied|ENOTFOUND/.test(e.message)) {
    console.error("数据库连不上，先跑 bash nexio.sh doctor 看具体是哪一项。");
  }
  try { await dbmod.close(); } catch { /* ignore */ }
  process.exit(1);
});
