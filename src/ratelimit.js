"use strict";
/* 滑动窗口限速：保证任意 1 秒窗口内的调用数不超过阈值。
   不用令牌桶——令牌桶允许「桶容量 + 速率」的瞬时突发，实测 1 秒内可冲到近 2 倍，
   会触发飞书 99991400 频控。发消息接口整体 50 次/秒、同一用户 5 QPS，这里各留余量。 */

class SlidingWindow {
  constructor(limit, windowMs = 1000) {
    this.limit = Math.max(1, limit);
    this.windowMs = windowMs;
    this.hits = [];
    this.last = Date.now();
  }
  prune(now) {
    const cut = now - this.windowMs;
    while (this.hits.length && this.hits[0] <= cut) this.hits.shift();
  }
  get free() { return this.limit - this.hits.length; }
  take(now) { this.hits.push(now); this.last = now; }
  waitMs(now) {
    this.prune(now);
    if (this.hits.length < this.limit) return 0;
    return Math.max(1, this.hits[0] + this.windowMs - now);
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

class RateLimiter {
  constructor({ globalQps = 40, perUserQps = 4 } = {}) {
    this.global = new SlidingWindow(globalQps);
    this.perUserQps = perUserQps;
    this.users = new Map();
    this.maxWaitMs = 30000;
  }
  userWindow(key) {
    let w = this.users.get(key);
    if (!w) {
      w = new SlidingWindow(this.perUserQps);
      this.users.set(key, w);
      if (this.users.size > 5000) {
        const now = Date.now();
        for (const [k, v] of this.users) if (now - v.last > 60000) this.users.delete(k);
      }
    }
    return w;
  }
  async acquire(userKey) {
    const deadline = Date.now() + this.maxWaitMs;
    for (;;) {
      const now = Date.now();
      const uw = this.userWindow(userKey);
      this.global.prune(now);
      uw.prune(now);
      // 两个窗口都有名额才一起占用
      if (this.global.free > 0 && uw.free > 0) {
        this.global.take(now);
        uw.take(now);
        return true;
      }
      const wait = Math.max(this.global.waitMs(now), uw.waitMs(now), 2);
      if (Date.now() + wait > deadline) return false;
      await sleep(Math.min(wait, 200));
    }
  }
}

module.exports = { RateLimiter, SlidingWindow };
