"use strict";
/* 共用测试工具：临时 SQLite、mock 飞书客户端、造课表 */
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

process.env.TZ = "Asia/Shanghai";
process.env.NODE_ENV = "test";
process.env.DB_DRIVER = "sqlite";
process.env.FEISHU_APP_ID = process.env.FEISHU_APP_ID || "cli_test";
process.env.FEISHU_APP_SECRET = process.env.FEISHU_APP_SECRET || "secret_test";
process.env.SESSION_SECRET = process.env.SESSION_SECRET || "test-session-secret-0123456789abcdef";
process.env.PUBLIC_BASE_URL = process.env.PUBLIC_BASE_URL || "https://nexio.example.com";

function tmpDb() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "nexio-test-"));
  const file = path.join(dir, "t.sqlite");
  process.env.SQLITE_PATH = file;
  // config 是单例，直接改运行时值
  const { config } = require("../src/config");
  config.db.driver = "sqlite";
  config.db.sqlitePath = file;
  return { dir, file };
}

const core = require("../src/core/shared");

// days=7 时铺满整周，保证任意 48 小时窗口内都有课，断言不随「今天星期几」漂移
function makeState({ userIndex = 0, classStart, coursesPerDay = 4, totalWeeks = 20, holidays = [], days = 5 } = {}) {
  const tc = core.newTimeConfig(1, "默认配置");
  const start = classStart || core.toISO(core.mondayOf(new Date()));
  const sch = core.newSchedule("schedule_1", "我的课表", 1, start, totalWeeks);
  const courses = [];
  let n = 0;
  for (let day = 1; day <= days; day++) {
    for (let k = 0; k < coursesPerDay; k++) {
      n += 1;
      const s = 1 + k * 2;
      courses.push({
        id: `c_${userIndex}_${n}`,
        name: `课程${userIndex}-${n}`,
        classroom: `A${100 + n}`,
        teacher: `教师${n}`,
        dayOfWeek: day,
        startSection: s,
        endSection: s + 1,
        startWeek: 1,
        endWeek: totalWeeks,
        weekType: 0,
        selectedWeeks: [],
        colorIndex: n % 11,
      });
    }
  }
  sch.courses = courses;
  return {
    schema: "nexio.web",
    version: 1,
    createdAt: Date.now(),
    updatedAt: Date.now(),
    activeScheduleId: "schedule_1",
    schedules: [sch],
    folders: [],
    timeConfigs: [tc],
    reminder: { enabled: true, minutes: 5 },
    appearance: {},
    holidays,
    uiPrefs: {},
  };
}

/** mock 飞书：记录每一次调用，并按 uuid 做幂等（与真实接口一致） */
function mockClient(opts = {}) {
  const calls = [];
  const seen = new Map();
  const failUuids = new Set(opts.failUuids || []);
  const failAlways = new Set(opts.failAlways || []);
  return {
    calls,
    stats: { calls: 0, retries: 0, tokenFetches: 0, errors: 0 },
    async sendMessage({ openId, uuid, content }) {
      calls.push({ openId, uuid, at: Date.now(), content });
      if (failAlways.has(uuid)) { const e = new Error("mock 持续失败"); e.code = 11232; throw e; }
      if (failUuids.has(uuid)) {
        failUuids.delete(uuid);
        const e = new Error("mock 偶发失败"); e.code = 11232; throw e;
      }
      if (seen.has(uuid)) return { messageId: seen.get(uuid), deduped: true };
      const id = `om_${uuid}`;
      seen.set(uuid, id);
      return { messageId: id };
    },
    async botInfo() { return { open_id: "ou_bot", app_name: "测试应用" }; },
    async call() { return { code: 0, data: {} }; },
  };
}

function fakeAuth(identity) {
  return {
    authorizeUrl: () => "https://accounts.feishu.cn/open-apis/authen/v1/authorize?mock=1",
    newState: () => "state-mock",
    newVerifier: () => "verifier-mock",
    async loginWithCode(code) {
      if (code === "bad") { const e = new Error("授权码无效"); e.code = 20003; throw e; }
      return { identity: identity(code), token: { accessToken: "u-mock" } };
    },
    async loginWithOauthCode(code) {
      return { identity: identity(code), token: { accessToken: "u-mock" } };
    },
  };
}

module.exports = { tmpDb, makeState, mockClient, fakeAuth, core };
