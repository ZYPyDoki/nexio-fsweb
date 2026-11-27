"use strict";
const { config } = require("../config");

let impl = null;

async function init() {
  if (impl) return impl;
  impl = config.db.driver === "sqlite"
    ? require("./sqlite").create(config.db)
    : require("./mysql").create(config.db);
  if (typeof impl.init === "function") await impl.init();
  return impl;
}

function db() {
  if (!impl) throw new Error("数据库尚未初始化，请先 await init()");
  return impl;
}

async function close() {
  if (impl) { await impl.close(); impl = null; }
}

module.exports = { init, db, close };
