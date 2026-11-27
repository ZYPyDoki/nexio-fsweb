"use strict";
/* 飞书 OAuth 封装：授权页参数、PKCE 端点路由、错误映射 */
require("./helpers"); // 设置测试环境变量（TZ、config 依赖项）
const authlib = require("../src/feishu/auth");

function stubFetch(reply) {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, init, body: JSON.parse(init.body) });
    return { status: 200, text: async () => JSON.stringify(reply) };
  };
  return { calls, fetchImpl };
}
const okToken = { code: 0, msg: "ok", access_token: "uat", refresh_token: "rt", expires_in: 7200, scope: "" };

module.exports = async ({ ok, eq }) => {
  const base = { appId: "cli_t", appSecret: "s", accountsBase: "https://accounts.feishu.cn", apiBase: "https://open.feishu.cn", pkce: true, scope: "" };

  // 1. 授权链接：response_type 必填 + PKCE 参数
  const a1 = authlib.create({}, { ...base, fetch: stubFetch(okToken).fetchImpl });
  const verifier = a1.newVerifier();
  const url = new URL(a1.authorizeUrl({ baseUrl: "https://app.example.com", state: "st", verifier }));
  eq("授权页路径正确", url.pathname, "/open-apis/authen/v1/authorize");
  eq("携带 response_type=code", url.searchParams.get("response_type"), "code");
  eq("携带 client_id", url.searchParams.get("client_id"), "cli_t");
  eq("携带 redirect_uri", url.searchParams.get("redirect_uri"), "https://app.example.com/api/auth/oauth/callback");
  eq("携带 state", url.searchParams.get("state"), "st");
  eq("challenge 为 S256 结果", url.searchParams.get("code_challenge"), authlib.challengeOf(verifier));
  eq("challenge 方法 S256", url.searchParams.get("code_challenge_method"), "S256");

  // 2. 带 verifier 的换码 → 官方受支持的 v2 端点组合
  const s2 = stubFetch(okToken);
  const a2 = authlib.create({}, { ...base, fetch: s2.fetchImpl });
  const t2 = await a2.exchangeCode("code1", { baseUrl: "https://app.example.com", verifier: a2.newVerifier() });
  eq("PKCE 换码走 v2 端点", s2.calls[0].url, "https://open.feishu.cn/open-apis/authen/v2/oauth/token");
  ok("请求体带 code_verifier", !!s2.calls[0].body.code_verifier);
  ok("请求体带 redirect_uri", s2.calls[0].body.redirect_uri === "https://app.example.com/api/auth/oauth/callback");
  eq("令牌解析正确", t2.accessToken, "uat");

  // 3. 免登码（无 verifier、无 redirect_uri）→ v3 端点
  const s3 = stubFetch(okToken);
  const stubClient = { call: async () => ({ code: 0, data: { open_id: "ou_free", name: "免登用户" } }) };
  const a3 = authlib.create(stubClient, { ...base, fetch: s3.fetchImpl });
  const r3 = await a3.loginWithCode("free-code");
  eq("免登换码走 v3 端点", s3.calls[0].url, "https://accounts.feishu.cn/oauth/v3/token");
  ok("免登不带 code_verifier", s3.calls[0].body.code_verifier === undefined);
  ok("免登不带 redirect_uri", s3.calls[0].body.redirect_uri === undefined);
  eq("免登返回身份", r3.identity.openId, "ou_free");

  // 4. 关闭 PKCE：授权页无 challenge，换码走 v3
  const s4 = stubFetch(okToken);
  const a4 = authlib.create({}, { ...base, pkce: false, fetch: s4.fetchImpl });
  const u4 = new URL(a4.authorizeUrl({ baseUrl: "https://app.example.com", state: "s", verifier: a4.newVerifier() }));
  ok("关闭 PKCE 后授权页无 challenge", !u4.searchParams.has("code_challenge"));
  await a4.exchangeCode("c", { baseUrl: "https://app.example.com", verifier: "v" });
  eq("关闭 PKCE 换码走 v3", s4.calls[0].url, "https://accounts.feishu.cn/oauth/v3/token");
  ok("关闭 PKCE 不传 verifier", s4.calls[0].body.code_verifier === undefined);

  // 5. 错误映射：20049 / 非零 code 抛 FeishuError
  const s5 = stubFetch({ code: 20049, msg: "PKCE validation failed" });
  const a5 = authlib.create({}, { ...base, fetch: s5.fetchImpl });
  let err = null;
  try { await a5.exchangeCode("c", { baseUrl: "https://app.example.com", verifier: "v" }); } catch (e) { err = e; }
  ok("20049 抛出 FeishuError", err && err.code === 20049, err && err.message);
};
