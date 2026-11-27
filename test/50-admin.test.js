"use strict";
/* 管理员授权：只有 ADMIN_OPEN_IDS 名单里的人能访问 /api/admin/*
   名单为空时默认拒绝——没有「第一个登录的人自动获得权限」这种隐式授权。
   设置方法：bash nexio.sh whoami 列出登录者 open_id，填进 .env 的 ADMIN_OPEN_IDS 后重启。 */
const { tmpDb, mockClient, fakeAuth } = require("./helpers");
const dbmod = require("../src/db");
const { config } = require("../src/config");

const H = { "x-requested-with": "nexio" };

module.exports = async ({ ok, eq }) => {
  tmpDb();
  await dbmod.close();
  config.adminOpenIds = [];

  const { buildApp } = require("../src/index");
  const auth = fakeAuth((code) => ({
    openId: `ou_${code}`, unionId: `on_${code}`, name: `用户${code}`, avatar: "", tenantKey: "t1",
  }));
  const app = await buildApp({ client: mockClient(), auth, logger: false, skipValidate: true });

  const login = async (code) => {
    const r = await app.inject({ method: "POST", url: "/api/auth/feishu-code", headers: H, payload: { code } });
    const c = r.cookies.find((x) => x.name === config.session.cookieName);
    return { [config.session.cookieName]: c.value };
  };

  // 名单为空：谁登录都不是管理员（哪怕他是第一个）
  const first = await login("first");
  const second = await login("second");
  const me1 = await app.inject({ method: "GET", url: "/api/me", cookies: first });
  const me2 = await app.inject({ method: "GET", url: "/api/me", cookies: second });
  eq("名单为空时首位登录者也不是管理员", me1.json().user.isAdmin, false);
  eq("名单为空时后来者也不是管理员", me2.json().user.isAdmin, false);
  eq("名单为空时管理接口一律 403", (await app.inject({ method: "GET", url: "/api/admin/stats", cookies: first })).statusCode, 403);

  // 配置名单后，只有名单内的人有权限
  config.adminOpenIds = ["ou_second"];
  const me1b = await app.inject({ method: "GET", url: "/api/me", cookies: first });
  const me2b = await app.inject({ method: "GET", url: "/api/me", cookies: second });
  eq("名单外的人仍无权限", me1b.json().user.isAdmin, false);
  eq("名单内的人获得权限", me2b.json().user.isAdmin, true);
  eq("名单内可访问管理接口", (await app.inject({ method: "GET", url: "/api/admin/stats", cookies: second })).statusCode, 200);
  eq("名单外访问管理接口被拒", (await app.inject({ method: "GET", url: "/api/admin/stats", cookies: first })).statusCode, 403);

  // 名单支持多人（逗号分隔）
  config.adminOpenIds = ["ou_first", "ou_second"];
  eq("名单可配置多人", (await app.inject({ method: "GET", url: "/api/admin/stats", cookies: first })).statusCode, 200);

  // 部署默认是 MySQL：缺密码时必须在启动前就报错，而不是跑起来才发现连不上
  const { validate } = require("../src/config");
  const driver = config.db.driver;
  const pwd = config.db.mysql.password;
  config.db.driver = "mysql";
  config.db.mysql.password = "";
  ok("MySQL 未填密码时配置校验直接报错", validate().some((e) => /MYSQL_PASSWORD/.test(e)));
  config.db.driver = driver;
  config.db.mysql.password = pwd;

  await app.close();
};
