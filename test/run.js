"use strict";
/* 极简测试跑器：无第三方依赖 */
const path = require("node:path");
const fs = require("node:fs");

const results = [];
let currentFile = "";

function ok(name, cond, extra) {
  results.push({ file: currentFile, name, pass: !!cond, extra });
  const tag = cond ? "PASS" : "FAIL";
  console.log(`${tag} ${name}${extra && !cond ? "  → " + extra : ""}`);
}
function eq(name, actual, expected) {
  const a = JSON.stringify(actual), b = JSON.stringify(expected);
  ok(name, a === b, `actual=${a} expected=${b}`);
}

async function run() {
  const dir = __dirname;
  const files = fs.readdirSync(dir).filter((f) => f.endsWith(".test.js")).sort();
  const only = process.argv[2];
  for (const f of files) {
    if (only && !f.includes(only)) continue;
    currentFile = f;
    console.log(`\n── ${f} ──`);
    try {
      await require(path.join(dir, f))({ ok, eq });
    } catch (e) {
      ok(`${f} 未捕获异常`, false, e.stack || e.message);
    }
  }
  const failed = results.filter((r) => !r.pass);
  console.log(`\n合计 ${results.length} 项，失败 ${failed.length} 项`);
  if (failed.length) {
    for (const f of failed) console.log(`  ✗ [${f.file}] ${f.name} ${f.extra || ""}`);
    process.exit(1);
  }
  console.log("ALL_TESTS_PASS");
}

module.exports = { run, ok, eq };
if (require.main === module) run();
