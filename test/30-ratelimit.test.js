"use strict";
const { RateLimiter } = require("../src/ratelimit");

module.exports = async ({ ok }) => {
  // 全局 40/s：100 个不同用户，理论耗时 ≥ (100-40)/40 = 1.5s
  const rl = new RateLimiter({ globalQps: 40, perUserQps: 4 });
  const stamps = [];
  const t0 = Date.now();
  for (let i = 0; i < 100; i++) {
    const got = await rl.acquire(`ou_${i}`);
    if (!got) { ok("限速器不应拒绝", false); return; }
    stamps.push(Date.now());
  }
  const elapsed = Date.now() - t0;
  ok("100 条不同用户消息耗时 ≥ 1.4s（受 40/s 约束）", elapsed >= 1400, `elapsed=${elapsed}ms`);

  // 任意 1 秒滑动窗口内不超过 burst + 少量抖动
  let maxInWindow = 0;
  for (let i = 0; i < stamps.length; i++) {
    let n = 0;
    for (let j = i; j < stamps.length && stamps[j] - stamps[i] < 1000; j++) n++;
    maxInWindow = Math.max(maxInWindow, n);
  }
  ok("任意 1 秒窗口内发送数 ≤ 40（硬限，飞书上限 50/s）", maxInWindow <= 40, `max=${maxInWindow}`);

  // 同一用户 4/s：12 条理论耗时 ≥ (12-4)/4 = 2s
  const rl2 = new RateLimiter({ globalQps: 1000, perUserQps: 4 });
  const t1 = Date.now();
  for (let i = 0; i < 12; i++) await rl2.acquire("ou_same");
  const el2 = Date.now() - t1;
  ok("同一用户 12 条耗时 ≥ 1.9s（受 4/s 约束）", el2 >= 1900, `elapsed=${el2}ms`);
};
