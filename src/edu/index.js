"use strict";
/* 教务导入深模块：对外只有 importTimetable 一个接口
   内部隐藏：设备登记 → 登录 → 逐周抓取 → 节次/周次归一化 → 令牌吊销。
   凭据纪律：passwordHash 与令牌只在本次调用栈内流转，返回值与日志都不含它们。 */
const { config } = require("../config");
const { createClient } = require("./qiangzhi");
const { normalize, toImportPayload } = require("./normalize");

function create(opts = {}) {
  const client = opts.client || createClient({
    baseUrl: config.edu.baseUrl,
    fetch: opts.fetch,
    timeoutMs: config.edu.timeoutMs,
    loginTimeoutMs: config.edu.loginTimeoutMs,
  });

  async function importTimetable({ username, passwordHash, deviceId, xn, xq, verificationCode, uuid, onProgress }) {
    const prep = await client.prepare(deviceId);
    if (prep.captcha && !verificationCode) {
      const e = new Error("教务系统要求验证码");
      e.code = "EDU_CAPTCHA_REQUIRED";
      e.captcha = prep.captcha;
      throw e;
    }

    const session = await client.login({
      username,
      passwordHash,
      deviceId: prep.deviceId,
      verificationCode,
      uuid: uuid || (prep.captcha ? prep.captcha.uuid : ""),
    });

    let raw;
    try {
      raw = await client.fetchTimetable({
        token: session.accessToken,
        xn,
        xq,
        maxWeeks: config.edu.maxWeeks,
        concurrency: config.edu.concurrency,
        gapMs: config.edu.gapMs,
        onProgress,
      });
    } finally {
      // 无论成败都吊销本次令牌：即使日志泄漏，令牌也已失效
      await client.revoke(session);
    }

    const normalized = normalize(raw);
    return { ...normalized, schedule: toImportPayload(normalized), user: session.user };
  }

  return { importTimetable };
}

module.exports = { create, normalize, toImportPayload, createClient };
