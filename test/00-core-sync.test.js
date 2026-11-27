"use strict";
const fs = require("node:fs");
const path = require("node:path");

module.exports = async ({ ok }) => {
  const server = path.resolve(__dirname, "../src/core/pure.js");
  const web = path.resolve(__dirname, "../../web-src/js/00-pure.js");
  ok("服务端排课核心存在", fs.existsSync(server));
  if (!fs.existsSync(web)) {
    console.log("SKIP 未找到 web-src（部署包内属正常），跳过一致性校验");
    return;
  }
  const a = fs.readFileSync(server);
  const b = fs.readFileSync(web);
  ok("服务端与浏览器排课核心字节一致（禁止各写一份）", a.equals(b),
    `server=${a.length}B web=${b.length}B，请运行 node scripts/sync-core.js`);
};
