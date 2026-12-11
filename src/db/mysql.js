"use strict";
/* MySQL 8 驱动：生产环境（宝塔一键装 MySQL） */
const mysql = require("mysql2/promise");

const DDL = [
  `CREATE TABLE IF NOT EXISTS users (
    open_id VARCHAR(64) NOT NULL,
    union_id VARCHAR(64) DEFAULT '',
    name VARCHAR(128) DEFAULT '',
    avatar VARCHAR(512) DEFAULT '',
    tenant_key VARCHAR(64) DEFAULT '',
    state_json LONGTEXT,
    state_version INT NOT NULL DEFAULT 0,
    reminder_enabled TINYINT NOT NULL DEFAULT 0,
    lead_minutes INT NOT NULL DEFAULT 5,
    created_at BIGINT NOT NULL,
    updated_at BIGINT NOT NULL,
    PRIMARY KEY (open_id),
    KEY idx_users_reminder (reminder_enabled)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci`,
  `CREATE TABLE IF NOT EXISTS sessions (
    token_hash CHAR(64) NOT NULL,
    open_id VARCHAR(64) NOT NULL,
    expires_at BIGINT NOT NULL,
    created_at BIGINT NOT NULL,
    PRIMARY KEY (token_hash),
    KEY idx_sessions_exp (expires_at)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci`,
  `CREATE TABLE IF NOT EXISTS jobs (
    id BIGINT NOT NULL AUTO_INCREMENT,
    job_key VARCHAR(191) NOT NULL,
    open_id VARCHAR(64) NOT NULL,
    date_iso CHAR(10) NOT NULL,
    due_at BIGINT NOT NULL,
    payload TEXT NOT NULL,
    status VARCHAR(12) NOT NULL DEFAULT 'pending',
    attempts INT NOT NULL DEFAULT 0,
    next_attempt_at BIGINT NOT NULL DEFAULT 0,
    last_error VARCHAR(500) DEFAULT NULL,
    message_id VARCHAR(64) DEFAULT NULL,
    sent_at BIGINT DEFAULT NULL,
    created_at BIGINT NOT NULL,
    PRIMARY KEY (id),
    UNIQUE KEY uniq_job_key (job_key),
    KEY idx_jobs_due (status, due_at),
    KEY idx_jobs_user (open_id, status)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci`,
  `CREATE TABLE IF NOT EXISTS logs (
    id BIGINT NOT NULL AUTO_INCREMENT,
    open_id VARCHAR(64) NOT NULL,
    job_key VARCHAR(191) DEFAULT '',
    ok TINYINT NOT NULL,
    code INT DEFAULT 0,
    msg VARCHAR(500) DEFAULT '',
    created_at BIGINT NOT NULL,
    PRIMARY KEY (id),
    KEY idx_logs_user (open_id, created_at),
    KEY idx_logs_time (created_at)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci`,
  // 教务导入记录：云端备份，绑定飞书 open_id。刻意没有任何凭据列。
  `CREATE TABLE IF NOT EXISTS edu_imports (
    id BIGINT NOT NULL AUTO_INCREMENT,
    open_id VARCHAR(64) NOT NULL,
    xn VARCHAR(16) NOT NULL,
    xq VARCHAR(4) NOT NULL,
    semester VARCHAR(24) NOT NULL,
    course_count INT NOT NULL DEFAULT 0,
    total_weeks INT NOT NULL DEFAULT 0,
    class_start CHAR(10) DEFAULT '',
    payload_json LONGTEXT,
    status VARCHAR(16) NOT NULL DEFAULT 'ok',
    error VARCHAR(500) DEFAULT '',
    created_at BIGINT NOT NULL,
    PRIMARY KEY (id),
    KEY idx_edu_user (open_id, created_at)
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_general_ci`,
];

function create(cfg) {
  const pool = mysql.createPool({
    host: cfg.mysql.host,
    port: cfg.mysql.port,
    user: cfg.mysql.user,
    password: cfg.mysql.password,
    database: cfg.mysql.database,
    waitForConnections: true,
    connectionLimit: cfg.mysql.connectionLimit,
    queueLimit: 0,
    charset: "utf8mb4_general_ci",
    timezone: "Z",
    supportBigNumbers: true,
    bigNumberStrings: false,
  });

  const q = async (sql, params = []) => {
    const [rows] = await pool.execute(sql, params);
    return rows;
  };
  const one = async (sql, params = []) => (await q(sql, params))[0] || null;

  return {
    driver: "mysql",
    async init() { for (const sql of DDL) await pool.query(sql); },
    async close() { await pool.end(); },

    async upsertUser(u) {
      const now = Date.now();
      await q(
        `INSERT INTO users (open_id,union_id,name,avatar,tenant_key,created_at,updated_at)
         VALUES (?,?,?,?,?,?,?)
         ON DUPLICATE KEY UPDATE union_id=VALUES(union_id), name=VALUES(name),
           avatar=VALUES(avatar), tenant_key=VALUES(tenant_key), updated_at=VALUES(updated_at)`,
        [u.openId, u.unionId || "", u.name || "", u.avatar || "", u.tenantKey || "", now, now],
      );
      return this.getUser(u.openId);
    },
    async getUser(openId) { return one(`SELECT * FROM users WHERE open_id=?`, [openId]); },
    async countUsers() { return (await one(`SELECT COUNT(*) AS n FROM users`)).n; },
    async listUsers(limit, offset) {
      return q(`SELECT open_id,name,avatar,state_version,reminder_enabled,lead_minutes,updated_at FROM users ORDER BY updated_at DESC LIMIT ? OFFSET ?`, [limit, offset]);
    },
    async listReminderUsers() {
      return q(`SELECT * FROM users WHERE reminder_enabled=1 AND state_json IS NOT NULL`);
    },
    async saveState(openId, stateJson, version) {
      await q(`UPDATE users SET state_json=?, state_version=?, updated_at=? WHERE open_id=?`, [stateJson, version, Date.now(), openId]);
    },
    async setReminder(openId, enabled, lead) {
      await q(`UPDATE users SET reminder_enabled=?, lead_minutes=?, updated_at=? WHERE open_id=?`, [enabled ? 1 : 0, lead, Date.now(), openId]);
    },

    async createSession(hash, openId, expiresAt) {
      await q(`INSERT INTO sessions (token_hash,open_id,expires_at,created_at) VALUES (?,?,?,?)`, [hash, openId, expiresAt, Date.now()]);
    },
    async getSession(hash) { return one(`SELECT * FROM sessions WHERE token_hash=? AND expires_at>?`, [hash, Date.now()]); },
    async deleteSession(hash) { await q(`DELETE FROM sessions WHERE token_hash=?`, [hash]); },
    async purgeSessions() { await q(`DELETE FROM sessions WHERE expires_at<=?`, [Date.now()]); },

    async insertJobs(rows) {
      if (!rows.length) return 0;
      let n = 0;
      const CHUNK = 100;
      for (let i = 0; i < rows.length; i += CHUNK) {
        const part = rows.slice(i, i + CHUNK);
        const ph = part.map(() => "(?,?,?,?,?,'pending',0,0,?)").join(",");
        const params = [];
        for (const r of part) params.push(r.jobKey, r.openId, r.dateISO, r.dueAt, r.payload, r.createdAt);
        const res = await q(
          `INSERT IGNORE INTO jobs (job_key,open_id,date_iso,due_at,payload,status,attempts,next_attempt_at,created_at) VALUES ${ph}`,
          params,
        );
        n += res.affectedRows || 0;
      }
      return n;
    },
    async dropFuturePending(openId, fromMs) {
      await q(`DELETE FROM jobs WHERE open_id=? AND status='pending' AND due_at>=?`, [openId, fromMs]);
    },
    async dueJobs(now, graceMs, limit) {
      return q(
        `SELECT * FROM jobs WHERE status='pending' AND due_at<=? AND due_at>? AND next_attempt_at<=? ORDER BY due_at LIMIT ?`,
        [now, now - graceMs, now, limit],
      );
    },
    async markSent(id, messageId, now = Date.now()) {
      await q(`UPDATE jobs SET status='sent', message_id=?, sent_at=?, last_error=NULL WHERE id=?`, [messageId || "", now, id]);
    },
    async markFailed(id, err, attempts, maxAttempts, backoffMs, now = Date.now()) {
      const dead = attempts >= maxAttempts;
      await q(`UPDATE jobs SET attempts=?, last_error=?, status=?, next_attempt_at=? WHERE id=?`,
        [attempts, String(err).slice(0, 500), dead ? "dead" : "pending", now + backoffMs, id]);
    },
    async markExpired(ids) {
      if (!ids.length) return;
      await q(`UPDATE jobs SET status='expired' WHERE id IN (${ids.map(() => "?").join(",")})`, ids);
    },
    async jobStats() {
      const rows = await q(`SELECT status, COUNT(*) AS n FROM jobs GROUP BY status`);
      const out = { pending: 0, sent: 0, failed: 0, dead: 0, expired: 0 };
      for (const r of rows) out[r.status] = Number(r.n);
      return out;
    },
    async upcoming(openId, fromMs, toMs, limit) {
      return q(`SELECT * FROM jobs WHERE open_id=? AND due_at>=? AND due_at<=? AND status IN ('pending','sent') ORDER BY due_at LIMIT ?`, [openId, fromMs, toMs, limit]);
    },
    async purgeJobs(beforeMs) { await q(`DELETE FROM jobs WHERE due_at<?`, [beforeMs]); },

    async addLog(e) {
      await q(`INSERT INTO logs (open_id,job_key,ok,code,msg,created_at) VALUES (?,?,?,?,?,?)`,
        [e.openId, e.jobKey || "", e.ok ? 1 : 0, e.code || 0, String(e.msg || "").slice(0, 500), e.at || Date.now()]);
    },
    async listLogs(openId, limit) {
      return openId
        ? q(`SELECT * FROM logs WHERE open_id=? ORDER BY id DESC LIMIT ?`, [openId, limit])
        : q(`SELECT * FROM logs ORDER BY id DESC LIMIT ?`, [limit]);
    },
    async purgeLogs(beforeMs) { await q(`DELETE FROM logs WHERE created_at<?`, [beforeMs]); },

    async addEduImport(r) {
      const res = await q(
        `INSERT INTO edu_imports (open_id,xn,xq,semester,course_count,total_weeks,class_start,payload_json,status,error,created_at)
         VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
        [r.openId, r.xn, r.xq, r.semester, r.courseCount || 0, r.totalWeeks || 0, r.classStart || "", r.payloadJson || "", r.status || "ok", r.error || "", r.createdAt || Date.now()],
      );
      return Number(res.insertId);
    },
    async listEduImports(openId, limit) {
      return q(
        `SELECT id,open_id,xn,xq,semester,course_count,total_weeks,class_start,status,error,created_at
         FROM edu_imports WHERE open_id=? ORDER BY id DESC LIMIT ?`,
        [openId, limit],
      );
    },
    async getEduImport(openId, id) {
      return one(`SELECT * FROM edu_imports WHERE open_id=? AND id=?`, [openId, id]);
    },
    async deleteEduImport(openId, id) {
      await q(`DELETE FROM edu_imports WHERE open_id=? AND id=?`, [openId, id]);
    },
  };
}

module.exports = { create, DDL };
