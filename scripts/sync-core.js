"use strict";
/* 把浏览器端 00-pure.js 原样复制到服务端，保证两端排课逻辑同一份源码 */
const fs = require("node:fs");
const path = require("node:path");

const src = path.resolve(__dirname, "../../web-src/js/00-pure.js");
const dst = path.resolve(__dirname, "../src/core/pure.js");

if (!fs.existsSync(src)) {
  console.error(`找不到源文件：${src}\n请在包含 web-src 的仓库根目录下运行。`);
  process.exit(1);
}
fs.mkdirSync(path.dirname(dst), { recursive: true });
fs.copyFileSync(src, dst);
console.log(`已同步排课核心 → ${path.relative(process.cwd(), dst)} (${fs.statSync(dst).size} 字节)`);
