"use strict";
/* 建表 / 升级：幂等，可重复执行。生产用 MySQL，本地用 SQLite。 */
const { config, validate } = require("../config");
const dbmod = require("./index");

async function main() {
  const errs = validate();
  if (errs.length) {
    console.error("配置有误：\n  - " + errs.join("\n  - "));
    process.exit(1);
  }
  await dbmod.init();
  const d = dbmod.db();
  console.log(`数据库驱动：${d.driver}`);
  if (d.driver === "mysql") console.log(`库：${config.db.mysql.database}@${config.db.mysql.host}:${config.db.mysql.port}`);
  else console.log(`文件：${config.db.sqlitePath}`);

  const users = await d.countUsers();
  const jobs = await d.jobStats();
  const total = Object.values(jobs).reduce((a, b) => a + b, 0);
  console.log("建表完成，当前记录数：");
  console.log(`  users=${users} jobs=${total}（待发送 ${jobs.pending} / 已发送 ${jobs.sent}）`);
  console.log("MIGRATE_OK");
  await dbmod.close();
}

main().catch((e) => { console.error("迁移失败：", e.message); process.exit(1); });
