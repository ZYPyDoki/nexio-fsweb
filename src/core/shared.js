"use strict";
/* 排课引擎：与浏览器端共用同一份 00-pure.js
   pure.js 由 scripts/sync-core.js 从 web-src/js/00-pure.js 原样复制，
   test/core-sync.test.js 会校验两者字节一致，禁止在这里另写一份逻辑。 */
const core = require("./pure");

module.exports = core;
