"use strict";
/* SQLite 驱动：本地开发 / 小规模自测用，零外部依赖（Node 22 内置 node:sqlite） */
const fs = require("node:fs");
const path = require("node:path");
const { DatabaseSync } = require("node:sqlite");

const DDL = [
  `CREATE TABLE IF NOT EXISTS users (
    open_id TEXT PRIMARY KEY,
    union_id TEXT,
    name TEXT,
    avatar TEXT,
    tenant_key TEXT,
    state_json TEXT,
    state_version INTEGER NOT NULL DEFAULT 0,
    reminder_enabled INTEGER NOT NULL DEFAULT 0,
    lead_minutes INTEGER NOT NULL DEFAULT 5,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS sessions (
    token_hash TEXT PRIMARY KEY,
    open_id TEXT NOT NULL,
    expires_at INTEGER NOT NULL,
    created_at INTEGER NOT NULL
  )`,
  `CREATE TABLE IF NOT EXISTS jobs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    job_key TEXT NOT NULL UNIQUE,
    open_id TEXT NOT NULL,
    date_iso TEXT NOT NULL,
    due_at INTEGER NOT NULL,
    payload TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending',
    attempts INTEGER NOT NULL DEFAULT 0,
    next_attempt_at INTEGER NOT NULL DEFAULT 0,
    last_error TEXT,
    message_id TEXT,
    sent_at INTEGER,
    created_at INTEGER NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_jobs_due ON jobs (status, due_at)`,
  `CREATE INDEX IF NOT EXISTS idx_jobs_user ON jobs (open_id, status)`,
  `CREATE TABLE IF NOT EXISTS logs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    open_id TEXT NOT NULL,
    job_key TEXT,
    ok INTEGER NOT NULL,
    code INTEGER,
    msg TEXT,
    created_at INTEGER NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_logs_user ON logs (open_id, created_at)`,
  // 教务导入记录：云端备份，绑定飞书 open_id。刻意没有任何凭据列。
  `CREATE TABLE IF NOT EXISTS edu_imports (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    open_id TEXT NOT NULL,
    xn TEXT NOT NULL,
    xq TEXT NOT NULL,
    semester TEXT NOT NULL,
    course_count INTEGER NOT NULL DEFAULT 0,
    total_weeks INTEGER NOT NULL DEFAULT 0,
    class_start TEXT DEFAULT '',
    payload_json TEXT,
    status TEXT NOT NULL DEFAULT 'ok',
    error TEXT DEFAULT '',
    created_at INTEGER NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS idx_edu_user ON edu_imports (open_id, created_at)`,
];

function create(cfg) {
  fs.mkdirSync(path.dirname(cfg.sqlitePath), { recursive: true });
  const db = new DatabaseSync(cfg.sqlitePath);
  db.exec("PRAGMA journal_mode = WAL");
  db.exec("PRAGMA busy_timeout = 5000");
  db.exec("PRAGMA synchronous = NORMAL");
  for (const sql of DDL) db.exec(sql);

  const run = (sql, params = []) => db.prepare(sql).run(...params);
  const get = (sql, params = []) => db.prepare(sql).get(...params) || null;
  const all = (sql, params = []) => db.prepare(sql).all(...params);

  return {
    driver: "sqlite",
    async close() { db.close(); },

    async upsertUser(u) {
      const now = Date.now();
      run(
        `INSERT INTO users (open_id, union_id, name, avatar, tenant_key, created_at, updated_at)
         VALUES (?,?,?,?,?,?,?)
         ON CONFLICT(open_id) DO UPDATE SET
           union_id=excluded.union_id, name=excluded.name, avatar=excluded.avatar,
           tenant_key=excluded.tenant_key, updated_at=excluded.updated_at`,
        [u.openId, u.unionId || "", u.name || "", u.avatar || "", u.tenantKey || "", now, now],
      );
      return this.getUser(u.openId);
    },
    async getUser(openId) { return get(`SELECT * FROM users WHERE open_id=?`, [openId]); },
    async countUsers() { return get(`SELECT COUNT(*) AS n FROM users`).n; },
    async listUsers(limit, offset) {
      return all(`SELECT open_id,name,avatar,state_version,reminder_enabled,lead_minutes,updated_at FROM users ORDER BY updated_at DESC LIMIT ? OFFSET ?`, [limit, offset]);
    },
    async listReminderUsers() {
      return all(`SELECT * FROM users WHERE reminder_enabled=1 AND state_json IS NOT NULL`);
    },
    async saveState(openId, stateJson, version) {
      run(`UPDATE users SET state_json=?, state_version=?, updated_at=? WHERE open_id=?`, [stateJson, version, Date.now(), openId]);
    },
    async setReminder(openId, enabled, lead) {
      run(`UPDATE users SET reminder_enabled=?, lead_minutes=?, updated_at=? WHERE open_id=?`, [enabled ? 1 : 0, lead, Date.now(), openId]);
    },

    async createSession(hash, openId, expiresAt) {
      run(`INSERT INTO sessions (token_hash,open_id,expires_at,created_at) VALUES (?,?,?,?)`, [hash, openId, expiresAt, Date.now()]);
    },
    async getSession(hash) {
      return get(`SELECT * FROM sessions WHERE token_hash=? AND expires_at>?`, [hash, Date.now()]);
    },
    async deleteSession(hash) { run(`DELETE FROM sessions WHERE token_hash=?`, [hash]); },
    async purgeSessions() { run(`DELETE FROM sessions WHERE expires_at<=?`, [Date.now()]); },

    async insertJobs(rows) {
      if (!rows.length) return 0;
      const stmt = db.prepare(
        `INSERT INTO jobs (job_key,open_id,date_iso,due_at,payload,status,attempts,next_attempt_at,created_at)
         VALUES (?,?,?,?,?,'pending',0,0,?)
         ON CONFLICT(job_key) DO NOTHING`,
      );
      let n = 0;
      db.exec("BEGIN");
      try {
        for (const r of rows) n += Number(stmt.run(r.jobKey, r.openId, r.dateISO, r.dueAt, r.payload, r.createdAt).changes);
        db.exec("COMMIT");
      } catch (e) { db.exec("ROLLBACK"); throw e; }
      return n;
    },
    async dropFuturePending(openId, fromMs) {
      run(`DELETE FROM jobs WHERE open_id=? AND status='pending' AND due_at>=?`, [openId, fromMs]);
    },
    async dueJobs(now, graceMs, limit) {
      return all(
        `SELECT * FROM jobs WHERE status='pending' AND due_at<=? AND due_at>? AND next_attempt_at<=?
         ORDER BY due_at LIMIT ?`, [now, now - graceMs, now, limit],
      );
    },
    async markSent(id, messageId, now = Date.now()) {
      run(`UPDATE jobs SET status='sent', message_id=?, sent_at=?, last_error=NULL WHERE id=?`, [messageId || "", now, id]);
    },
    async markFailed(id, err, attempts, maxAttempts, backoffMs, now = Date.now()) {
      const dead = attempts >= maxAttempts;
      run(`UPDATE jobs SET attempts=?, last_error=?, status=?, next_attempt_at=? WHERE id=?`,
        [attempts, String(err).slice(0, 500), dead ? "dead" : "pending", now + backoffMs, id]);
    },
    async markExpired(ids) {
      if (!ids.length) return;
      run(`UPDATE jobs SET status='expired' WHERE id IN (${ids.map(() => "?").join(",")})`, ids);
    },
    async jobStats() {
      const rows = all(`SELECT status, COUNT(*) AS n FROM jobs GROUP BY status`);
      const out = { pending: 0, sent: 0, failed: 0, dead: 0, expired: 0 };
      for (const r of rows) out[r.status] = r.n;
      return out;
    },
    async upcoming(openId, fromMs, toMs, limit) {
      return all(`SELECT * FROM jobs WHERE open_id=? AND due_at>=? AND due_at<=? AND status IN ('pending','sent') ORDER BY due_at LIMIT ?`, [openId, fromMs, toMs, limit]);
    },
    async purgeJobs(beforeMs) { run(`DELETE FROM jobs WHERE due_at<?`, [beforeMs]); },

    async addLog(e) {
      run(`INSERT INTO logs (open_id,job_key,ok,code,msg,created_at) VALUES (?,?,?,?,?,?)`,
        [e.openId, e.jobKey || "", e.ok ? 1 : 0, e.code || 0, String(e.msg || "").slice(0, 500), e.at || Date.now()]);
    },
    async listLogs(openId, limit) {
      return openId
        ? all(`SELECT * FROM logs WHERE open_id=? ORDER BY id DESC LIMIT ?`, [openId, limit])
        : all(`SELECT * FROM logs ORDER BY id DESC LIMIT ?`, [limit]);
    },
    async purgeLogs(beforeMs) { run(`DELETE FROM logs WHERE created_at<?`, [beforeMs]); },

    async addEduImport(r) {
      const res = run(
        `INSERT INTO edu_imports (open_id,xn,xq,semester,course_count,total_weeks,class_start,payload_json,status,error,created_at)
         VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
        [r.openId, r.xn, r.xq, r.semester, r.courseCount || 0, r.totalWeeks || 0, r.classStart || "", r.payloadJson || "", r.status || "ok", r.error || "", r.createdAt || Date.now()],
      );
      return Number(res.lastInsertRowid);
    },
    async listEduImports(openId, limit) {
      return all(
        `SELECT id,open_id,xn,xq,semester,course_count,total_weeks,class_start,status,error,created_at
         FROM edu_imports WHERE open_id=? ORDER BY id DESC LIMIT ?`,
        [openId, limit],
      );
    },
    async getEduImport(openId, id) {
      return get(`SELECT * FROM edu_imports WHERE open_id=? AND id=?`, [openId, id]);
    },
    async deleteEduImport(openId, id) {
      run(`DELETE FROM edu_imports WHERE open_id=? AND id=?`, [openId, id]);
    },
  };
}

module.exports = { create };
