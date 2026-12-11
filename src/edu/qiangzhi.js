"use strict";
/* 强智教务（新版前后端分离 API）适配器
   唯一知道学校端点、字段、节次偏移与令牌生命周期的地方；学校改接口只改这里。
   凭据纪律：请求体与令牌只在函数局部变量里流转，错误信息里绝不包含它们。 */

const DEFAULT_BASE_URL = "https://zhxy.gzgmzyxy.cn";

function err(code, message, extra) {
  const e = new Error(message);
  e.code = code;
  if (extra) Object.assign(e, extra);
  return e;
}

/** 与学校前端一致：13 位毫秒时间戳 + 不补零随机数 */
function newDeviceId() {
  return `${Date.now()}${Math.floor(1e7 * Math.random())}`;
}

function createClient(opts = {}) {
  const baseUrl = String(opts.baseUrl || DEFAULT_BASE_URL).replace(/\/+$/, "");
  const fetchImpl = opts.fetch || globalThis.fetch;
  const timeoutMs = opts.timeoutMs || 10000;
  const loginTimeoutMs = opts.loginTimeoutMs || 5000;
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  async function call(path, { method = "GET", body, query, token = "", timeout = timeoutMs } = {}) {
    const url = new URL(baseUrl + path);
    for (const [k, v] of Object.entries(query || {})) {
      if (v !== undefined && v !== null && v !== "") url.searchParams.set(k, String(v));
    }
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), timeout);
    let res;
    let text = "";
    try {
      res = await fetchImpl(url, {
        method,
        headers: {
          "Content-Type": "application/json;charset=UTF-8",
          Accept: "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: ctl.signal,
      });
      text = await res.text();
    } catch (e) {
      if (e && e.name === "AbortError") throw err("EDU_TIMEOUT", "教务系统响应超时");
      throw err("EDU_NETWORK", "无法连接教务系统");
    } finally {
      clearTimeout(timer);
    }

    let data = null;
    try { data = text ? JSON.parse(text) : null; } catch { data = null; }
    if (res.status === 401 || res.status === 403) throw err("EDU_UNAUTHORIZED", "教务系统登录已失效");
    if (!res.ok) throw err("EDU_HTTP", `教务系统返回 ${res.status}`);
    if (data === null) throw err("EDU_BAD_JSON", "教务系统返回了非 JSON 内容");
    return data;
  }

  /** 令牌失效必须中断整次导入；其余错误按「最佳努力」吞掉 */
  async function bestEffort(fn, fallback) {
    try { return await fn(); } catch (e) {
      if (e && e.code === "EDU_UNAUTHORIZED") throw e;
      return fallback;
    }
  }

  /** 设备登记：现部署只回 {deviceId}（未开验证码）；若返回 uuid 则视为开启了图形验证码 */
  async function prepare(deviceId) {
    const id = String(deviceId || "").trim() || newDeviceId();
    const data = await bestEffort(() => call("/api/Campus/getVierificationCode", { query: { deviceId: id }, timeout: 5000 }), null);
    const uuid = data ? String(data.uuid || data.UUID || data.Uuid || "") : "";
    const captcha = uuid
      ? { uuid, image: String(data.img || data.Img || data.image || data.Image || data.base64 || "") }
      : null;
    return { deviceId: String((data && data.deviceId) || id), captcha };
  }

  async function login({ username, passwordHash, deviceId, verificationCode = "", uuid = "" }) {
    const data = await call("/api/Campus/Login", {
      method: "POST",
      timeout: loginTimeoutMs,
      body: {
        UserName: username,
        Password: passwordHash,
        VerificationCode: verificationCode || "1",
        UUID: uuid || "1",
        DeviceId: deviceId || newDeviceId(),
      },
    });
    const d = data && data.Data;
    if (!data || data.Status !== true || !d || !d.access_token) {
      throw err("EDU_LOGIN_FAILED", String((data && data.Message) || "学号或密码不正确").slice(0, 80));
    }
    return {
      accessToken: String(d.access_token),
      refreshToken: String(d.refresh_token || ""),
      user: {
        sub: String(d.sub || ""),
        name: String(d.name || ""),
        role: String(d.role || ""),
        nickname: String(d.nickname || ""),
      },
    };
  }

  /** 抓取整学期：配置 + 节次时间 + 第 1 周日期 + 逐周课表 + 校历节假日 */
  async function fetchTimetable({ token, xn = "", xq = "", maxWeeks = 30, concurrency = 3, gapMs = 200, onProgress }) {
    const progress = (phase, done, total) => {
      try { if (onProgress) onProgress({ phase, done, total }); } catch { /* 进度回调不影响主流程 */ }
    };

    progress("config", 0, 1);
    const config = await call("/api/Scheduler/GetCurrentConfig", { token });
    const XN = String(xn || config.XN || "").trim();
    const XQ = String(xq || config.XQ || "").trim();
    if (!XN || !XQ) throw err("EDU_NO_SEMESTER", "未取到学年学期信息");
    const totalWeeks = Math.min(Math.max(1, Number(config.ZZC) || 20), Math.max(1, maxWeeks));

    const jcsj = await bestEffort(() => call("/api/SchoolCalendar/getJCSJList", { token }), null);
    const sectionTimes = (jcsj && Array.isArray(jcsj.JCSJList) ? jcsj.JCSJList : []);
    const weekDates = await bestEffort(
      () => call("/api/Scheduler/GetWeekRLByZC", { method: "POST", token, body: { XN, XQ, ZC: 1 } }),
      null,
    );

    // 逐周抓取：固定并发 + 起始间隔，避免触发学校风控
    const weeks = new Array(totalWeeks).fill(null);
    const failed = [];
    let cursor = 0;
    let done = 0;
    let nextAt = 0;
    const gate = async () => {
      const now = Date.now();
      const wait = nextAt - now;
      nextAt = Math.max(now, nextAt) + Math.max(0, gapMs);
      if (wait > 0) await sleep(wait);
    };
    const worker = async () => {
      for (;;) {
        const i = cursor;
        cursor += 1;
        if (i >= totalWeeks) return;
        const zc = i + 1;
        await gate();
        try {
          const data = await call("/api/Scheduler/GetMyKeBiaoDataByZCZWZX", { method: "POST", token, body: { XN, XQ, ZC: zc } });
          weeks[i] = { zc, data };
        } catch (e) {
          if (e && e.code === "EDU_UNAUTHORIZED") throw e;
          failed.push(zc);
        }
        done += 1;
        progress("weeks", done, totalWeeks);
      }
    };
    await Promise.all(Array.from({ length: Math.min(Math.max(1, concurrency), totalWeeks) }, worker));
    if (failed.length >= totalWeeks) throw err("EDU_UPSTREAM", "课表接口全部失败");

    const holidays = await fetchHolidays({ token, XN, XQ, weekDates, totalWeeks });
    return { config, xn: XN, xq: XQ, sectionTimes, weekDates, weeks, failedWeeks: failed, holidays };
  }

  async function fetchHolidays({ token, XN, XQ, weekDates, totalWeeks }) {
    const first = Array.isArray(weekDates) && weekDates.length ? weekDates[0] : null;
    const full = first ? String(first.FullDay || first.fullDay || "") : "";
    const fm = /^(\d{4})-(\d{2})-\d{2}/.exec(full);
    let startISO = fm ? `${fm[1]}-${fm[2]}-${fm[3]}` : "";
    if (!startISO && first) {
      const month = Number(first.Month != null ? first.Month : first.month);
      const day = Number(first.Day != null ? first.Day : first.day);
      if (month >= 1 && month <= 12 && day >= 1 && day <= 31) {
        let year = Number(String(XN).slice(0, 4)) || new Date().getFullYear();
        if (month < 6) year += 1;
        startISO = `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
      }
    }
    if (!startISO) return [];

    const out = [];
    const months = Math.min(8, Math.ceil((totalWeeks * 7) / 28) + 1);
    const [y, m] = startISO.split("-").map(Number);
    for (let i = 0; i < months; i++) {
      const month = new Date(Date.UTC(y, m - 1 + i, 1)).getUTCMonth() + 1;
      const data = await bestEffort(
        () => call("/api/SchoolCalendar/getXiaoLiList", { method: "POST", token, body: { XN, XQ, Month: month } }),
        null,
      );
      if (data && Array.isArray(data.XiaoLiList)) for (const it of data.XiaoLiList) out.push(it);
    }
    return out;
  }

  /** 用完即焚：吊销本次登录拿到的令牌，失败不影响导入结果 */
  async function revoke(session) {
    if (!session) return;
    const token = session.accessToken || "";
    const jobs = [];
    if (session.refreshToken) {
      jobs.push(call("/api/Campus/RevokeRefreshToken", { token, query: { refreshToken: session.refreshToken }, timeout: 3000 }));
    }
    if (token) {
      jobs.push(call("/api/Campus/RevokeAccessToken", { token, query: { accessToken: token }, timeout: 3000 }));
    }
    await Promise.allSettled(jobs);
  }

  return { baseUrl, prepare, login, fetchTimetable, revoke, newDeviceId };
}

module.exports = { createClient, newDeviceId, DEFAULT_BASE_URL };
