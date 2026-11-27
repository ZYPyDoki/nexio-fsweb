"use strict";
/* 接口层：登录、数据隔离、并发版本、CSRF、提醒开关、管理员守卫 */
const { tmpDb, makeState, mockClient, fakeAuth, core } = require("./helpers");
const dbmod = require("../src/db");
const { config } = require("../src/config");

const H = { "x-requested-with": "nexio" };

module.exports = async ({ ok, eq }) => {
  tmpDb();
  await dbmod.close();
  config.adminOpenIds = ["ou_admin"];
  const { buildApp } = require("../src/index");
  const client = mockClient();
  const auth = fakeAuth((code) => ({
    openId: code === "admin-code" ? "ou_admin" : `ou_${code}`,
    unionId: `on_${code}`, name: `用户${code}`, avatar: "", tenantKey: "t1",
  }));
  const app = await buildApp({ client, auth, logger: false, skipValidate: true });

  // 健康检查
  const health = await app.inject({ method: "GET", url: "/healthz" });
  eq("健康检查 200", health.statusCode, 200);

  // CSRF：写操作缺自定义头
  const noHeader = await app.inject({ method: "POST", url: "/api/auth/feishu-code", payload: { code: "a" } });
  eq("缺少 CSRF 头被拒绝", noHeader.statusCode, 403);

  // 回归：空 body + JSON 头不应被解析层 400（曾导致"发送测试卡片"bad request）
  const emptyJson = await app.inject({ method: "POST", url: "/api/reminder/test", headers: { ...H, "content-type": "application/json" } });
  eq("空 body JSON 请求可到达业务层（未登录 401 而非 400）", emptyJson.statusCode, 401);

  // 未登录访问数据
  const anon = await app.inject({ method: "GET", url: "/api/state" });
  eq("未登录读课表 401", anon.statusCode, 401);

  // 免登失败
  const badLogin = await app.inject({ method: "POST", url: "/api/auth/feishu-code", headers: H, payload: { code: "bad" } });
  eq("无效 code 返回 401", badLogin.statusCode, 401);

  // 用户 A 登录
  const loginA = await app.inject({ method: "POST", url: "/api/auth/feishu-code", headers: H, payload: { code: "alice" } });
  eq("免登成功", loginA.statusCode, 200);
  const cookieA = { [config.session.cookieName]: loginA.cookies.find((c) => c.name === config.session.cookieName).value };
  ok("下发了会话 Cookie", !!cookieA[config.session.cookieName]);
  const httpOnly = loginA.cookies.find((c) => c.name === config.session.cookieName).httpOnly;
  ok("会话 Cookie 为 HttpOnly", !!httpOnly);

  const meA = await app.inject({ method: "GET", url: "/api/me", cookies: cookieA });
  eq("A 身份正确", meA.json().user.openId, "ou_alice");

  // A 上传课表
  const monday = core.toISO(core.mondayOf(new Date()));
  const stateA = makeState({ userIndex: 1, classStart: monday, coursesPerDay: 2, days: 7 });
  const putA = await app.inject({ method: "PUT", url: "/api/state", headers: H, cookies: cookieA, payload: { state: stateA, baseVersion: 0 } });
  eq("A 上传成功", putA.statusCode, 200);
  eq("版本号递增到 1", putA.json().version, 1);

  // 用户 B 登录后看不到 A 的数据
  const loginB = await app.inject({ method: "POST", url: "/api/auth/feishu-code", headers: H, payload: { code: "bob" } });
  const cookieB = { [config.session.cookieName]: loginB.cookies.find((c) => c.name === config.session.cookieName).value };
  const stateB = await app.inject({ method: "GET", url: "/api/state", cookies: cookieB });
  eq("B 初始课表为空（数据隔离）", stateB.json().state, null);

  // B 上传自己的课表后，A 的内容不受影响
  const stateBdata = makeState({ userIndex: 2, classStart: monday, coursesPerDay: 1 });
  await app.inject({ method: "PUT", url: "/api/state", headers: H, cookies: cookieB, payload: { state: stateBdata, baseVersion: 0 } });
  const backA = await app.inject({ method: "GET", url: "/api/state", cookies: cookieA });
  eq("A 的课程数不被 B 覆盖", backA.json().state.schedules[0].courses.length, stateA.schedules[0].courses.length);
  eq("A 的版本仍为 1", backA.json().version, 1);

  // 乐观并发
  const stale = await app.inject({ method: "PUT", url: "/api/state", headers: H, cookies: cookieA, payload: { state: stateA, baseVersion: 0 } });
  eq("过期版本返回 409", stale.statusCode, 409);
  const forced = await app.inject({ method: "PUT", url: "/api/state", headers: H, cookies: cookieA, payload: { state: stateA, baseVersion: 0, force: true } });
  eq("强制覆盖成功", forced.statusCode, 200);

  // 非法结构
  const badState = await app.inject({ method: "PUT", url: "/api/state", headers: H, cookies: cookieA, payload: { state: { foo: 1 } } });
  eq("非法 state 被拒绝", badState.statusCode, 400);

  // 开启提醒 → 物化任务
  const enable = await app.inject({ method: "PUT", url: "/api/reminder", headers: H, cookies: cookieA, payload: { enabled: true, leadMinutes: 5 } });
  eq("开启提醒成功", enable.statusCode, 200);
  const rem = await app.inject({ method: "GET", url: "/api/reminder", cookies: cookieA });
  ok("提醒列表已生成", rem.json().upcoming.length > 0, `n=${rem.json().upcoming.length}`);
  const remB = await app.inject({ method: "GET", url: "/api/reminder", cookies: cookieB });
  eq("B 未开启提醒时列表为空", remB.json().upcoming.length, 0);

  // 测试卡片只发给自己
  const testSend = await app.inject({ method: "POST", url: "/api/reminder/test", headers: H, cookies: cookieA });
  eq("测试卡片发送成功", testSend.statusCode, 200);
  eq("测试卡片收件人是本人", client.calls[client.calls.length - 1].openId, "ou_alice");

  // 关闭提醒 → 未来任务清空
  await app.inject({ method: "PUT", url: "/api/reminder", headers: H, cookies: cookieA, payload: { enabled: false } });
  const remOff = await app.inject({ method: "GET", url: "/api/reminder", cookies: cookieA });
  eq("关闭后待提醒清空", remOff.json().upcoming.length, 0);

  // 管理员守卫
  const notAdmin = await app.inject({ method: "GET", url: "/api/admin/stats", cookies: cookieA });
  eq("非管理员访问运维接口 403", notAdmin.statusCode, 403);
  const loginAdmin = await app.inject({ method: "POST", url: "/api/auth/feishu-code", headers: H, payload: { code: "admin-code" } });
  const cookieAdmin = { [config.session.cookieName]: loginAdmin.cookies.find((c) => c.name === config.session.cookieName).value };
  const adminStats = await app.inject({ method: "GET", url: "/api/admin/stats", cookies: cookieAdmin });
  eq("管理员可读统计", adminStats.statusCode, 200);
  ok("统计含用户数", adminStats.json().users >= 3, JSON.stringify(adminStats.json().users));

  // OAuth 跳转与 state 校验
  const start = await app.inject({ method: "GET", url: "/api/auth/oauth/start" });
  eq("授权跳转 302", start.statusCode, 302);
  ok("跳转到飞书授权页", String(start.headers.location).includes("authen/v1/authorize"));
  const mismatch = await app.inject({ method: "GET", url: "/api/auth/oauth/callback?code=x&state=wrong" });
  ok("state 不匹配时不下发会话", !mismatch.cookies.some((c) => c.name === config.session.cookieName));

  // 登出后会话失效
  await app.inject({ method: "POST", url: "/api/auth/logout", headers: H, cookies: cookieA });
  const afterLogout = await app.inject({ method: "GET", url: "/api/me", cookies: cookieA });
  eq("登出后 401", afterLogout.statusCode, 401);

  await app.close();
};
