"use strict";
/* 本地联调用：在 SQLite 库里造一个用户和会话，打印 Cookie 值。
   仅限开发环境（NODE_ENV=production 时拒绝运行），不要放到生产服务器上使用。 */
const { config } = require("../src/config");
const dbmod = require("../src/db");
const session = require("../src/session");
const { makeState } = require("../test/helpers");

async function main() {
  if (config.env === "production") {
    console.error("拒绝在生产环境创建调试会话");
    process.exit(1);
  }
  if (config.db.driver !== "sqlite") {
    console.error("调试会话仅支持 DB_DRIVER=sqlite");
    process.exit(1);
  }
  await dbmod.init();
  const openId = process.argv[2] || "ou_dev_local";
  const name = process.argv[3] || "本地同学";
  const user = await dbmod.db().upsertUser({ openId, name, unionId: "on_dev", tenantKey: "dev" });
  if (!user.state_json) {
    const core = require("../src/core/shared");
    // 铺满整周，保证任意时间点都有「待推送」，联调结果不随星期几漂移
    const state = makeState({ userIndex: 99, classStart: core.toISO(core.mondayOf(new Date())), coursesPerDay: 3, days: 7 });
    await dbmod.db().saveState(openId, JSON.stringify(state), 1);
  }
  const crypto = require("node:crypto");
  const token = crypto.randomBytes(32).toString("base64url");
  await dbmod.db().createSession(session.hash(token), openId, Date.now() + 86400000);
  console.log(JSON.stringify({ openId, cookieName: config.session.cookieName, token }));
  await dbmod.close();
}

main().catch((e) => { console.error(e); process.exit(1); });
