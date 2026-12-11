"use strict";
/* 强智教务导入：归一化纯函数 + 适配器契约 + 路由安全断言
   全程 mock，不碰真实网络；重点验证「凭据不落库、不进日志、不回显」。 */
const { tmpDb, mockClient, fakeAuth } = require("./helpers");
const dbmod = require("../src/db");
const { config } = require("../src/config");
const { normalize, toImportPayload, classStartFrom, contiguousRuns } = require("../src/edu/normalize");
const { createClient } = require("../src/edu/qiangzhi");

const H = { "x-requested-with": "nexio", "x-forwarded-proto": "https" };
const MD5 = "0123456789ABCDEF0123456789ABCDEF"; // 合成摘要，仅用于断言「不泄漏」

const CFG = { XN: "2026-2027", XQ: "1", ZC: 3, ZZC: 4, ZZXJS: 1, SKJS: 4, WZXJS: 1, KBKG: 1 };
const JCSJ = [
  { JC: 1, KSSJ: "07:30:00", JSSJ: "08:00:00" },
  { JC: 2, KSSJ: "08:00:00", JSSJ: "08:45:00" },
  { JC: 3, KSSJ: "08:55:00", JSSJ: "09:40:00" },
  { JC: 4, KSSJ: "10:00:00", JSSJ: "10:45:00" },
  { JC: 5, KSSJ: "14:00:00", JSSJ: "14:45:00" },
  { JC: 6, KSSJ: "19:00:00", JSSJ: "19:45:00" },
];
const KB = { KCMC: "信息技术B", JSXM: "吴娇", JSBH: "综合楼815", BJMC: "26级计算机应用技术3班", XQJ: 1, SJDXHList: [1, 2], XKKH: "A1" };
const KB2 = { KCMC: "高等数学", JSXM: "李老师", JSBH: "教学楼201", XQJ: 3, SJDXHList: [3], XKKH: "B2" };
const ZWZX_EVENING = { KCMC: "", JD: "2", XQJ: 1, SJDXH: 1 };
const ZWZX_MORNING = { KCMC: "", JD: "1", XQJ: 2, SJDXH: 1 };

function rawBundle(overrides = {}) {
  return {
    config: CFG,
    xn: "2026-2027",
    xq: "1",
    sectionTimes: JCSJ,
    weekDates: [{ Month: 9, Day: 7 }, { Month: 9, Day: 8 }, { Month: 9, Day: 9 }, { Month: 9, Day: 10 }, { Month: 9, Day: 11 }, { Month: 9, Day: 12 }, { Month: 9, Day: 13 }],
    weeks: [
      { zc: 1, data: { kBPrints: [KB], zWZXPrints: [ZWZX_EVENING, ZWZX_MORNING] } },
      { zc: 2, data: { kBPrints: [KB], zWZXPrints: [] } },
      { zc: 3, data: { kBPrints: [KB2], zWZXPrints: [] } },
      { zc: 4, data: { kBPrints: [KB], zWZXPrints: [] } },
    ],
    holidays: [
      { LX: "节假日", NYR: "2026-10-01", BZ: "国庆节" },
      { LX: "节假日", NYR: "2026-10-02", BZ: "国庆节" },
      { LX: "工作日", NYR: "2026-10-03", BZ: "" },
      // 跨月重复返回的同一批节假日，必须按日期去重
      { LX: "节假日", NYR: "2026-10-01", BZ: "国庆节" },
      { LX: "节假日", NYR: "2026-10-02", BZ: "国庆节" },
    ],
    ...overrides,
  };
}

function jsonRes(status, data) {
  return { ok: status >= 200 && status < 300, status, text: async () => JSON.stringify(data) };
}

function mockFetch(routes) {
  const calls = [];
  const fn = async (url, init = {}) => {
    const u = new URL(url);
    const key = `${init.method || "GET"} ${u.pathname}`;
    calls.push({
      key,
      query: Object.fromEntries(u.searchParams.entries()),
      body: init.body ? JSON.parse(init.body) : null,
      headers: init.headers || {},
    });
    const handler = routes[key];
    if (!handler) return jsonRes(404, { Message: "not found" });
    const out = typeof handler === "function" ? handler(u, init, calls[calls.length - 1]) : handler;
    return out && typeof out.text === "function" ? out : jsonRes(200, out);
  };
  fn.calls = calls;
  return fn;
}

function okRoutes(overrides = {}) {
  return {
    "GET /api/Campus/getVierificationCode": { deviceId: "dev1" },
    "POST /api/Campus/Login": (u, init, call) => (call.body.Password === MD5
      ? jsonRes(200, { Status: true, Code: "310", Message: "登陆成功", Data: { access_token: "tok", refresh_token: "ref", expires_at: "2026-12-11 01:15:21", sub: "1", name: "2026001", role: "学生", nickname: "测试同学" } })
      : jsonRes(200, { Status: false, Code: "311", Message: "用户名或密码错误" })),
    "GET /api/Scheduler/GetCurrentConfig": { ...CFG, ZZC: 3 },
    "GET /api/SchoolCalendar/getJCSJList": { result: true, JCSJList: JCSJ },
    "POST /api/Scheduler/GetWeekRLByZC": [{ Month: 9, Day: 7 }],
    "POST /api/Scheduler/GetMyKeBiaoDataByZCZWZX": (u, init, call) => (call.body.ZC === 2
      ? jsonRes(500, { Message: "boom" })
      : jsonRes(200, { kBPrints: [KB], zWZXPrints: [] })),
    "POST /api/SchoolCalendar/getXiaoLiList": { result: true, XiaoLiList: [{ LX: "节假日", NYR: "2026-10-01", BZ: "国庆节" }] },
    "GET /api/Campus/RevokeAccessToken": { Status: true },
    "GET /api/Campus/RevokeRefreshToken": { Status: true },
    ...overrides,
  };
}

module.exports = async ({ ok, eq }) => {
  /* ── 1. 归一化纯函数 ─────────────────────────────────── */
  eq("连续节次切分", contiguousRuns([1, 2, 4, 5, 6, 9]), [[1, 2], [4, 6], [9, 9]]);
  eq("开学日期：秋季学期取学年首年", classStartFrom([{ Month: 9, Day: 7 }], "2026-2027", Date.now()), "2026-09-07");
  eq("开学日期：春季学期跨年 +1", classStartFrom([{ Month: 2, Day: 24 }], "2026-2027", Date.now()), "2027-02-24");
  eq("开学日期：优先用 FullDay", classStartFrom([{ FullDay: "2026-09-07 00:00:00" }], "2026-2027", Date.now()), "2026-09-07");

  const n = normalize(rawBundle(), { now: 1 });
  eq("学期标识", n.semester, "2026-2027-1");
  eq("开学日期", n.classStart, "2026-09-07");
  eq("总周数取 ZZC", n.totalWeeks, 4);
  eq("节次分段（早自习+上午归 morning）", n.counts, { morning: 4, afternoon: 1, evening: 1 });
  eq("上午节次时间", n.times.morning, { 1: "07:30-08:00", 2: "08:00-08:45", 3: "08:55-09:40", 4: "10:00-10:45" });
  eq("下午节次时间", n.times.afternoon, { 1: "14:00-14:45" });
  eq("晚自习节次时间", n.times.evening, { 1: "19:00-19:45" });
  ok("已取到节次时间", n.hasTimes === true);

  const byName = (name) => n.courses.find((c) => c.name === name);
  eq("课程数", n.courses.length, 4);
  const it = byName("信息技术B");
  ok("课表节次 = SJDXHList + 早自习节数", it && it.startSection === 2 && it.endSection === 3, JSON.stringify(it));
  eq("逐周聚合 selectedWeeks", it.selectedWeeks, [1, 2, 4]);
  ok("非连续周次写入提示", /调课/.test(it.note), it.note);
  eq("课程字段映射（教师/教室/星期）", [it.teacher, it.classroom, it.dayOfWeek], ["吴娇", "综合楼815", 1]);
  const evening = byName("晚自习");
  ok("晚自习节次 = SJDXH + 早自习 + 上课节数", evening && evening.startSection === 6 && evening.endSection === 6, JSON.stringify(evening));
  const morning = byName("早自习");
  ok("早自习不偏移", morning && morning.startSection === 1 && morning.dayOfWeek === 2, JSON.stringify(morning));
  eq("单周课程周次", byName("高等数学").selectedWeeks, [3]);
  eq("节假日合并", n.holidays.map((h) => [h.start, h.end, h.name, h.type]), [["2026-10-01", "2026-10-02", "国庆节", "holiday"]]);
  eq("节假日跨月重复按日期去重", n.holidays.length, 1);
  eq("统计：抓取周数", n.stats.fetchedWeeks, 4);

  const withFail = normalize(rawBundle({ weeks: [{ zc: 1, data: { kBPrints: [KB], zWZXPrints: [] } }, { zc: 2, data: null }] }), { now: 1 });
  eq("失败周记录", withFail.stats.failedWeeks, [2]);

  const capped = normalize({
    config: { XN: "2026-2027", XQ: "1", ZZC: 2, ZZXJS: 0, SKJS: 10, WZXJS: 0 },
    xn: "2026-2027", xq: "1", sectionTimes: [], weekDates: [{ Month: 9, Day: 7 }],
    weeks: [{ zc: 1, data: { kBPrints: [{ KCMC: "超长课", XQJ: 1, SJDXHList: [9], XKKH: "X" }], zWZXPrints: [] } }],
  }, { now: 1 });
  eq("单段超 8 节被裁剪", capped.counts.morning, 8);
  ok("裁剪给出警告", capped.warnings.some((w) => /超出单段/.test(w)), JSON.stringify(capped.warnings));
  eq("超范围课程被忽略", capped.courses.length, 0);

  const payload = toImportPayload(n, { now: 1 });
  eq("载荷与前端导入契约同构", [payload.kind, payload.source, payload.hasMeta, payload.start, payload.total], ["schedule", "qiangzhi", true, "2026-09-07", 4]);
  ok("载荷带 meta 便于去重", payload.meta.source === "qiangzhi" && payload.meta.semester === "2026-2027-1");

  /* ── 2. 适配器契约 ───────────────────────────────────── */
  const fetchOk = mockFetch(okRoutes());
  const client = createClient({ baseUrl: "https://edu.test", fetch: fetchOk, timeoutMs: 1000, loginTimeoutMs: 1000 });
  const prep = await client.prepare("dev1");
  eq("设备登记：未开验证码", [prep.deviceId, prep.captcha], ["dev1", null]);

  const session = await client.login({ username: "2026001", passwordHash: MD5, deviceId: "dev1" });
  eq("登录拿到令牌", session.accessToken, "tok");
  eq("登录返回用户信息", session.user.nickname, "测试同学");
  const loginCall = fetchOk.calls.find((c) => c.key === "POST /api/Campus/Login");
  eq("登录请求体字段", Object.keys(loginCall.body).sort(), ["DeviceId", "Password", "UUID", "UserName", "VerificationCode"]);
  eq("验证码回退为 1", [loginCall.body.VerificationCode, loginCall.body.UUID], ["1", "1"]);

  let loginErr = null;
  try { await client.login({ username: "2026001", passwordHash: "FFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFF", deviceId: "dev1" }); } catch (e) { loginErr = e; }
  ok("密码错误抛 EDU_LOGIN_FAILED", loginErr && loginErr.code === "EDU_LOGIN_FAILED", String(loginErr && loginErr.code));
  ok("错误信息不含密码摘要", loginErr && !loginErr.message.includes("FFFFFFFFFFFFFFFFFFFFFFFFFFFFFFFF"), loginErr && loginErr.message);

  const progress = [];
  const raw = await client.fetchTimetable({ token: "tok", maxWeeks: 30, concurrency: 3, gapMs: 0, onProgress: (p) => progress.push(p) });
  eq("逐周抓取次数 = ZZC", fetchOk.calls.filter((c) => c.key === "POST /api/Scheduler/GetMyKeBiaoDataByZCZWZX").length, 3);
  eq("失败周被记录而不中断", raw.failedWeeks, [2]);
  ok("进度回调覆盖 weeks 阶段", progress.some((p) => p.phase === "weeks" && p.done === 3), JSON.stringify(progress.slice(-3)));
  eq("学期来自配置", [raw.xn, raw.xq], ["2026-2027", "1"]);

  await client.revoke(session);
  const revokeCalls = fetchOk.calls.filter((c) => c.key.includes("Revoke"));
  eq("用完即焚：吊销两个令牌", revokeCalls.length, 2);
  ok("吊销带 accessToken", revokeCalls.some((c) => c.key.endsWith("RevokeAccessToken") && c.query.accessToken === "tok"));

  const captchaClient = createClient({
    baseUrl: "https://edu.test",
    fetch: mockFetch(okRoutes({ "GET /api/Campus/getVierificationCode": { deviceId: "dev1", uuid: "u-1", img: "data:image/png;base64,AAA" } })),
    timeoutMs: 1000,
  });
  const prep2 = await captchaClient.prepare("dev1");
  eq("开启验证码时可识别", [prep2.captcha.uuid, prep2.captcha.image], ["u-1", "data:image/png;base64,AAA"]);

  const unauth = createClient({
    baseUrl: "https://edu.test",
    fetch: mockFetch(okRoutes({ "GET /api/Scheduler/GetCurrentConfig": jsonRes(401, { Message: "Authorization has been denied for this request." }) })),
    timeoutMs: 1000,
  });
  let unauthErr = null;
  try { await unauth.fetchTimetable({ token: "bad", gapMs: 0 }); } catch (e) { unauthErr = e; }
  ok("令牌失效抛 EDU_UNAUTHORIZED", unauthErr && unauthErr.code === "EDU_UNAUTHORIZED", String(unauthErr && unauthErr.code));

  /* ── 3. 路由层：鉴权、限流、凭据零留存 ───────────────── */
  tmpDb();
  await dbmod.close();
  const saved = { ...config.edu };
  config.edu.requireHttps = true;
  config.edu.importPerWindow = 10;
  config.edu.maxFails = 3;
  config.edu.cooldownMs = 60000;
  config.edu.maxConcurrent = 2;

  const { buildApp } = require("../src/index");
  const seen = [];
  let eduImpl = async () => { throw new Error("未设置"); };
  const app = await buildApp({
    client: mockClient(),
    auth: fakeAuth((code) => ({ openId: `ou_${code}`, unionId: "", name: `用户${code}`, avatar: "", tenantKey: "" })),
    logger: false,
    skipValidate: true,
    edu: { importTimetable: (args) => { seen.push(args); return eduImpl(args); } },
  });

  const anon = await app.inject({ method: "POST", url: "/api/edu/import", headers: H, payload: { username: "2026001", password: MD5 } });
  eq("未登录导入 401", anon.statusCode, 401);

  const login = await app.inject({ method: "POST", url: "/api/auth/feishu-code", headers: H, payload: { code: "stu" } });
  const cookie = { [config.session.cookieName]: login.cookies.find((c) => c.name === config.session.cookieName).value };

  const noCsrf = await app.inject({ method: "POST", url: "/api/edu/import", headers: { "x-forwarded-proto": "https" }, cookies: cookie, payload: { username: "2026001", password: MD5 } });
  eq("缺 CSRF 头 403", noCsrf.statusCode, 403);

  const noHttps = await app.inject({ method: "POST", url: "/api/edu/import", headers: { "x-requested-with": "nexio" }, cookies: cookie, payload: { username: "2026001", password: MD5 } });
  eq("非 HTTPS 403", noHttps.statusCode, 403);

  const badUser = await app.inject({ method: "POST", url: "/api/edu/import", headers: H, cookies: cookie, payload: { username: "学号 带空格", password: MD5 } });
  eq("学号格式错误 400", badUser.statusCode, 400);
  const badPwd = await app.inject({ method: "POST", url: "/api/edu/import", headers: H, cookies: cookie, payload: { username: "2026001", password: "明文密码" } });
  eq("非 MD5 摘要 400", badPwd.statusCode, 400);
  ok("格式错误时不触达适配器", seen.length === 0, `calls=${seen.length}`);

  // 守卫只看本次请求是否走 HTTPS：已开 SSL 但 PUBLIC_BASE_URL 仍是 http 的过渡期不应被误拦
  const savedBase = config.publicBaseUrl;
  config.publicBaseUrl = "http://example.com";
  eduImpl = async () => { const e = new Error("用户名或密码错误"); e.code = "EDU_LOGIN_FAILED"; throw e; };
  const httpsWithHttpBase = await app.inject({ method: "POST", url: "/api/edu/import", headers: H, cookies: cookie, payload: { username: "2026001", password: MD5 } });
  eq("请求走 HTTPS 时不受 PUBLIC_BASE_URL 影响", httpsWithHttpBase.statusCode, 422);
  config.publicBaseUrl = savedBase;

  // 成功导入
  eduImpl = async () => ({
    semester: "2026-2027-1", xn: "2026-2027", xq: "1", classStart: "2026-09-07", totalWeeks: 20,
    stats: { courseCount: 12, failedWeeks: [] }, warnings: [],
    schedule: { kind: "schedule", source: "qiangzhi", courses: [{ name: "信息技术B" }] },
    user: { nickname: "测试同学" },
  });
  const good = await app.inject({ method: "POST", url: "/api/edu/import", headers: H, cookies: cookie, payload: { username: "2026001", password: MD5, deviceId: "dev-1" } });
  eq("导入成功 200", good.statusCode, 200);
  const body = good.json();
  ok("返回 schedule 载荷", body.ok && body.schedule && body.schedule.source === "qiangzhi", JSON.stringify(body).slice(0, 120));
  const lastCall = seen[seen.length - 1];
  eq("适配器收到大写 MD5", lastCall.passwordHash, MD5);
  eq("适配器收到设备 ID", lastCall.deviceId, "dev-1");
  ok("响应体不含密码摘要", !JSON.stringify(body).includes(MD5));

  const row = await dbmod.db().getEduImport("ou_stu", body.id);
  ok("导入记录已落库", !!row && row.semester === "2026-2027-1" && Number(row.course_count) === 12, JSON.stringify(row).slice(0, 120));
  ok("导入记录不含凭据", !JSON.stringify(row).includes(MD5));
  const logs = await dbmod.db().listLogs("ou_stu", 20);
  ok("审计日志不含凭据", !JSON.stringify(logs).includes(MD5));
  ok("审计日志记录了导入事件", logs.some((l) => l.job_key === "edu-import" && Number(l.ok) === 1));

  // 列表 / 详情 / 删除
  const list = await app.inject({ method: "GET", url: "/api/edu/imports", cookies: cookie });
  eq("导入历史 1 条", list.json().imports.length, 1);
  const detail = await app.inject({ method: "GET", url: `/api/edu/imports/${body.id}`, cookies: cookie });
  ok("详情可取回载荷（换设备重新应用）", detail.json().schedule && detail.json().schedule.source === "qiangzhi");
  const otherLogin = await app.inject({ method: "POST", url: "/api/auth/feishu-code", headers: H, payload: { code: "other" } });
  const otherCookie = { [config.session.cookieName]: otherLogin.cookies.find((c) => c.name === config.session.cookieName).value };
  const otherDetail = await app.inject({ method: "GET", url: `/api/edu/imports/${body.id}`, cookies: otherCookie });
  eq("他人无法读取我的导入记录", otherDetail.statusCode, 404);
  const del = await app.inject({ method: "DELETE", url: `/api/edu/imports/${body.id}`, headers: H, cookies: cookie });
  eq("删除导入记录", del.statusCode, 200);
  const gone = await app.inject({ method: "GET", url: `/api/edu/imports/${body.id}`, cookies: cookie });
  eq("删除后 404", gone.statusCode, 404);

  // 验证码分支
  eduImpl = async () => { const e = new Error("教务系统要求验证码"); e.code = "EDU_CAPTCHA_REQUIRED"; e.captcha = { uuid: "u-1", image: "data:image/png;base64,AAA" }; throw e; };
  const cap = await app.inject({ method: "POST", url: "/api/edu/import", headers: H, cookies: cookie, payload: { username: "2026001", password: MD5 } });
  eq("需要验证码 409", cap.statusCode, 409);
  ok("验证码图片回传前端", cap.json().captcha && cap.json().captcha.uuid === "u-1");

  // 登录失败：422 + 连续失败冷却
  eduImpl = async () => { const e = new Error("用户名或密码错误"); e.code = "EDU_LOGIN_FAILED"; throw e; };
  const fail1 = await app.inject({ method: "POST", url: "/api/edu/import", headers: H, cookies: cookie, payload: { username: "2026001", password: MD5 } });
  eq("登录失败 422", fail1.statusCode, 422);
  ok("失败响应不回显摘要", !JSON.stringify(fail1.json()).includes(MD5));
  await app.inject({ method: "POST", url: "/api/edu/import", headers: H, cookies: cookie, payload: { username: "2026001", password: MD5 } });
  await app.inject({ method: "POST", url: "/api/edu/import", headers: H, cookies: cookie, payload: { username: "2026001", password: MD5 } });
  const cooled = await app.inject({ method: "POST", url: "/api/edu/import", headers: H, cookies: cookie, payload: { username: "2026001", password: MD5 } });
  eq("连续失败触发冷却 429", cooled.statusCode, 429);
  ok("冷却提示可读", /失败次数过多/.test(cooled.json().error), cooled.json().error);

  // 频率限制
  config.edu.maxFails = 99;
  config.edu.importPerWindow = 2;
  config.edu.windowMs = 600000;
  const login2 = await app.inject({ method: "POST", url: "/api/auth/feishu-code", headers: H, payload: { code: "stu2" } });
  const cookie2 = { [config.session.cookieName]: login2.cookies.find((c) => c.name === config.session.cookieName).value };
  eduImpl = async () => ({ semester: "2026-2027-1", xn: "2026-2027", xq: "1", classStart: "2026-09-07", totalWeeks: 20, stats: { courseCount: 1, failedWeeks: [] }, warnings: [], schedule: { kind: "schedule" }, user: {} });
  await app.inject({ method: "POST", url: "/api/edu/import", headers: H, cookies: cookie2, payload: { username: "2026001", password: MD5 } });
  await app.inject({ method: "POST", url: "/api/edu/import", headers: H, cookies: cookie2, payload: { username: "2026001", password: MD5 } });
  const limited = await app.inject({ method: "POST", url: "/api/edu/import", headers: H, cookies: cookie2, payload: { username: "2026001", password: MD5 } });
  eq("窗口内超频 429", limited.statusCode, 429);
  ok("超频提示可读", /频繁/.test(limited.json().error), limited.json().error);

  Object.assign(config.edu, saved);
  await app.close();
};
