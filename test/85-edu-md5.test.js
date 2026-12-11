"use strict";
/* 前端本地 MD5 必须与标准 MD5 逐字节一致
   直接从 public/index.html 抽取实现与 node:crypto 对照，避免「明文不出端」却算出错误摘要。 */
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const crypto = require("node:crypto");

module.exports = async ({ ok, eq }) => {
  const html = fs.readFileSync(path.join(__dirname, "..", "public", "index.html"), "utf8");
  const m = /function md5Hex\(input\) \{[\s\S]*?\n\}/.exec(html);
  ok("能在前端源码里找到 md5Hex", !!m);
  if (!m) return;

  const sandbox = { TextEncoder };
  vm.createContext(sandbox);
  vm.runInContext(`${m[0]}\nthis.md5Hex = md5Hex;`, sandbox);

  const cases = [
    "", "a", "abc", "123456", "2026080427",
    "中文密码", "P@ssw0rd!中文", "😀emoji",
    "a".repeat(55), "a".repeat(56), "a".repeat(64), "a".repeat(100),
  ];
  for (const c of cases) {
    const expected = crypto.createHash("md5").update(c, "utf8").digest("hex").toUpperCase();
    const label = c.length > 12 ? `${c.slice(0, 10)}…（${c.length} 字符）` : JSON.stringify(c);
    eq(`MD5 一致 ${label}`, sandbox.md5Hex(c), expected);
  }
  ok("输出为 32 位大写十六进制", /^[0-9A-F]{32}$/.test(sandbox.md5Hex("x")));
  ok("非字符串输入不抛异常", /^[0-9A-F]{32}$/.test(sandbox.md5Hex(null)) && /^[0-9A-F]{32}$/.test(sandbox.md5Hex(undefined)));
};
