"use strict";
/* 飞书服务端 API 客户端
   - tenant_access_token：优先 v3 client_credentials，失败回落旧版 internal
   - 令牌缓存 + 单飞（并发只打一次）
   - 网络错误 / 5xx / 频控码自动退避重试 */
const { config } = require("../config");

const RETRYABLE_CODES = new Set([99991400, 11232, 230020, 11233]);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

class FeishuError extends Error {
  constructor(code, msg, extra) {
    super(msg || `飞书接口错误 ${code}`);
    this.code = code;
    this.extra = extra || null;
  }
}

function create(opts = {}) {
  const appId = opts.appId || config.feishu.appId;
  const appSecret = opts.appSecret || config.feishu.appSecret;
  const apiBase = opts.apiBase || config.feishu.apiBase;
  const accountsBase = opts.accountsBase || config.feishu.accountsBase;
  const timeoutMs = opts.timeoutMs || config.feishu.timeoutMs;
  const fetchImpl = opts.fetch || globalThis.fetch;

  let cached = null;      // { token, expiresAt }
  let inflight = null;
  const stats = { calls: 0, retries: 0, tokenFetches: 0, errors: 0 };

  async function raw(url, { method = "GET", headers = {}, body, timeout = timeoutMs } = {}) {
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), timeout);
    try {
      const res = await fetchImpl(url, {
        method,
        headers: { "Content-Type": "application/json; charset=utf-8", ...headers },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: ctl.signal,
      });
      const text = await res.text();
      let json = null;
      try { json = JSON.parse(text); } catch { /* 非 JSON */ }
      return { status: res.status, json, text };
    } finally {
      clearTimeout(timer);
    }
  }

  async function fetchTenantToken() {
    stats.tokenFetches += 1;
    // v3：OAuth2 client_credentials，返回 access_token（JWT）
    try {
      const r = await raw(`${accountsBase}/oauth/v3/token`, {
        method: "POST",
        body: { grant_type: "client_credentials", client_id: appId, client_secret: appSecret },
      });
      if (r.json && r.json.code === 0 && r.json.access_token) {
        return { token: r.json.access_token, expiresAt: Date.now() + (Number(r.json.expires_in) || 7200) * 1000 };
      }
      if (!config.feishu.tokenFallback) {
        throw new FeishuError(r.json?.code || r.status, r.json?.msg || r.json?.error_description || "获取 tenant_access_token 失败");
      }
    } catch (e) {
      if (!config.feishu.tokenFallback) throw e;
    }
    // 回落：旧版 internal（仍可用，官方标记为历史版本）
    const r2 = await raw(`${apiBase}/open-apis/auth/v3/tenant_access_token/internal`, {
      method: "POST",
      body: { app_id: appId, app_secret: appSecret },
    });
    if (!r2.json || r2.json.code !== 0 || !r2.json.tenant_access_token) {
      throw new FeishuError(r2.json?.code || r2.status, r2.json?.msg || "获取 tenant_access_token 失败");
    }
    return { token: r2.json.tenant_access_token, expiresAt: Date.now() + (Number(r2.json.expire) || 7200) * 1000 };
  }

  async function tenantToken(force = false) {
    const now = Date.now();
    if (!force && cached && cached.expiresAt - 300000 > now) return cached.token;
    if (inflight) return inflight;
    inflight = (async () => {
      try {
        cached = await fetchTenantToken();
        return cached.token;
      } finally { inflight = null; }
    })();
    return inflight;
  }

  /** 以应用身份调用；自动带 token、重试、令牌过期重取 */
  async function call(pathname, { method = "GET", body, query, retries = 3, token } = {}) {
    const qs = query ? `?${new URLSearchParams(query).toString()}` : "";
    const url = pathname.startsWith("http") ? pathname + qs : apiBase + pathname + qs;
    let lastErr = null;
    for (let attempt = 0; attempt <= retries; attempt++) {
      stats.calls += 1;
      let tk;
      try {
        tk = token || await tenantToken();
      } catch (e) { lastErr = e; await sleep(300 * (attempt + 1)); continue; }
      let r;
      try {
        r = await raw(url, { method, headers: { Authorization: `Bearer ${tk}` }, body });
      } catch (e) {
        lastErr = new FeishuError(-1, `网络错误：${e.message}`);
        stats.retries += 1;
        await sleep(400 * (attempt + 1));
        continue;
      }
      const code = r.json?.code;
      if (r.status === 200 && code === 0) return r.json;
      // 令牌失效：强制刷新后重试
      if ([99991661, 99991663, 99991668].includes(code) && !token) {
        cached = null;
        stats.retries += 1;
        continue;
      }
      if (r.status >= 500 || RETRYABLE_CODES.has(code)) {
        lastErr = new FeishuError(code ?? r.status, r.json?.msg || `HTTP ${r.status}`, r.json?.error);
        stats.retries += 1;
        await sleep(code === 99991400 ? 1000 * (attempt + 1) : 400 * (attempt + 1));
        continue;
      }
      stats.errors += 1;
      throw new FeishuError(code ?? r.status, r.json?.msg || r.text?.slice(0, 200) || `HTTP ${r.status}`, r.json?.error);
    }
    stats.errors += 1;
    throw lastErr || new FeishuError(-1, "调用失败");
  }

  /** 发单聊卡片；uuid 做 1 小时幂等 */
  async function sendMessage({ openId, msgType = "interactive", content, uuid, receiveIdType = "open_id" }) {
    const body = {
      receive_id: openId,
      msg_type: msgType,
      content: typeof content === "string" ? content : JSON.stringify(content),
    };
    if (uuid) body.uuid = String(uuid).slice(0, 50);
    const res = await call("/open-apis/im/v1/messages", { method: "POST", body, query: { receive_id_type: receiveIdType } });
    return { messageId: res.data?.message_id || "", raw: res };
  }

  async function botInfo() {
    const res = await call("/open-apis/bot/v3/info");
    return res.bot || res.data || null;
  }

  return { call, raw, tenantToken, sendMessage, botInfo, stats, FeishuError, accountsBase, apiBase, appId, appSecret };
}

module.exports = { create, FeishuError, RETRYABLE_CODES };
