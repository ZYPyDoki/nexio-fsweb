"use strict";
/* 飞书登录：客户端内免登 + 浏览器 OAuth 授权码
   现行接口（2026）：
     授权页  https://accounts.feishu.cn/open-apis/authen/v1/authorize（response_type=code 必填）
     换令牌  无 PKCE → https://accounts.feishu.cn/oauth/v3/token
             有 PKCE → https://open.feishu.cn/open-apis/authen/v2/oauth/token
       依据官方文档：授权页的 code_challenge 目前仅与 v2 令牌端点组成受支持组合
       （v3 文档 2026-06 / 授权页文档 2026-08）。v3 会拒绝"无 challenge 绑定却带
       code_verifier"的请求（20049）。待飞书让 v3 支持授权页 PKCE 后改回单端点。
     用户信息 https://open.feishu.cn/open-apis/authen/v1/user_info
   旧的 authen/v1/access_token 已被官方标记历史版本，这里不使用。 */
const crypto = require("node:crypto");
const { config } = require("../config");
const { FeishuError } = require("./client");

function b64url(buf) {
  return Buffer.from(buf).toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
function newVerifier() { return b64url(crypto.randomBytes(48)); }
function challengeOf(verifier) { return b64url(crypto.createHash("sha256").update(verifier).digest()); }
function newState() { return b64url(crypto.randomBytes(16)); }

function create(client, opts = {}) {
  const accountsBase = opts.accountsBase || config.feishu.accountsBase;
  const apiBase = opts.apiBase || config.feishu.apiBase;
  const appId = opts.appId || config.feishu.appId;
  const appSecret = opts.appSecret || config.feishu.appSecret;
  const usePkce = opts.pkce !== undefined ? opts.pkce : config.feishu.pkce;
  const scope = opts.scope !== undefined ? opts.scope : config.feishu.oauthScope;
  const fetchImpl = opts.fetch || globalThis.fetch;

  function redirectUri(baseUrl) {
    const base = (baseUrl || config.publicBaseUrl || "").replace(/\/+$/, "");
    return `${base}/api/auth/oauth/callback`;
  }

  /** 浏览器授权链接 */
  function authorizeUrl({ baseUrl, state, verifier }) {
    const p = new URLSearchParams({
      client_id: appId,
      response_type: "code",
      redirect_uri: redirectUri(baseUrl),
      state: state || newState(),
    });
    if (scope) p.set("scope", scope);
    if (usePkce && verifier) {
      p.set("code_challenge", challengeOf(verifier));
      p.set("code_challenge_method", "S256");
    }
    return `${accountsBase}/open-apis/authen/v1/authorize?${p.toString()}`;
  }

  /** 授权码 / 免登码 → user_access_token */
  async function exchangeCode(code, { baseUrl, verifier, withRedirect = true } = {}) {
    const body = {
      grant_type: "authorization_code",
      client_id: appId,
      client_secret: appSecret,
      code,
    };
    if (withRedirect) body.redirect_uri = redirectUri(baseUrl);

    // PKCE 开启且本次带 verifier → 走官方文档标注的 v2 组合；否则走 v3
    const withPkce = !!(usePkce && verifier);
    if (withPkce) body.code_verifier = verifier;
    const tokenUrl = withPkce ? `${apiBase}/open-apis/authen/v2/oauth/token` : `${accountsBase}/oauth/v3/token`;

    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), config.feishu.timeoutMs);
    let r;
    try {
      const res = await fetchImpl(tokenUrl, {
        method: "POST",
        headers: { "Content-Type": "application/json; charset=utf-8" },
        body: JSON.stringify(body),
        signal: ctl.signal,
      });
      const text = await res.text();
      try { r = JSON.parse(text); } catch { r = { code: res.status, msg: text.slice(0, 200) }; }
    } finally { clearTimeout(timer); }

    if (!r || r.code !== 0 || !r.access_token) {
      const code2 = r?.code ?? -1;
      let msg = r?.msg || r?.error_description || "换取 user_access_token 失败";
      if (code2 === 20049) msg += "（PKCE 校验失败：请确认 OAUTH_PKCE 与飞书端点组合，或设 0 关闭）";
      if (code2 === 20003 || code2 === 20004) msg += "（授权码无效或已使用，请重新登录）";
      throw new FeishuError(code2, msg, r?.error);
    }
    return {
      accessToken: r.access_token,
      refreshToken: r.refresh_token || "",
      expiresIn: Number(r.expires_in) || 7200,
      scope: r.scope || "",
    };
  }

  /** user_access_token → 用户身份 */
  async function userInfo(userAccessToken) {
    const res = await client.call("/open-apis/authen/v1/user_info", { token: userAccessToken, retries: 1 });
    const d = res.data || {};
    if (!d.open_id) throw new FeishuError(res.code ?? -1, "未取到 open_id");
    return {
      openId: d.open_id,
      unionId: d.union_id || "",
      name: d.name || d.en_name || "",
      avatar: d.avatar_url || "",
      tenantKey: d.tenant_key || "",
      email: d.email || d.enterprise_email || "",
    };
  }

  /** 免登：前端 tt.requestAuthCode 拿到的 code（无 redirect_uri） */
  async function loginWithCode(code) {
    const tk = await exchangeCode(code, { withRedirect: false });
    return { identity: await userInfo(tk.accessToken), token: tk };
  }

  /** 浏览器 OAuth 回调 */
  async function loginWithOauthCode(code, { baseUrl, verifier } = {}) {
    const tk = await exchangeCode(code, { baseUrl, verifier, withRedirect: true });
    return { identity: await userInfo(tk.accessToken), token: tk };
  }

  return { authorizeUrl, exchangeCode, userInfo, loginWithCode, loginWithOauthCode, redirectUri, newVerifier, newState, challengeOf };
}

module.exports = { create, newVerifier, newState, challengeOf, b64url };
