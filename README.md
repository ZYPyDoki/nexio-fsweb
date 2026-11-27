# Nexio 课程表 · 飞书后端

300–500 人规模的多用户课程表服务：飞书内免登进入，每人一份课表，服务器在课前定时私聊推送飞书卡片。Fastify 5 + MySQL 8（可选 SQLite），Node ≥ 20，无框架魔法，零外部服务依赖。

**部署**：见 [DEPLOY-宝塔.md](DEPLOY-宝塔.md)（宝塔面板一键向导）或其附录 E（无宝塔通用部署）。
**运维**：所有日常操作走一条入口 `bash nexio.sh <命令>`，见下方速查。

---

## 架构

```
飞书客户端 ──OAuth免登──▶ ┌────────────────────────────────────────┐
                         │  Fastify (127.0.0.1:PORT，Nginx 反代对外) │
浏览器 ──/ 静态页────────▶ │  routes/  auth · data · admin           │
                         │    │        │       │                    │
                         │  session  scheduler  ratelimit           │
                         │  (Cookie  (课前提醒   (滑动窗口           │
                         │   +乐观锁)  队列)      40/s · 4/s)        │
                         │    │        │                            │
                         │  feishu/  core/                          │
                         │  令牌/OAuth 排课引擎(与前端同源)           │
                         │    │                                     │
                         │  db/  MySQL ⇄ SQLite 双驱动              │
                         │       users · jobs · logs                │
                         └────────────────────────────────────────┘
cron: tick(发提醒) · planAll(物化未来48h) · purge(清理) —— 单进程 fork，禁止 cluster
```

关键设计（改动前请先读）：

- **域名只有一处**：`.env` 的 `PUBLIC_BASE_URL`。换域名用 `bash nexio.sh domain <地址>`，全项目跟随。
- **排课逻辑两端同源**：`src/core/pure.js` 由 `scripts/sync-core.js` 从浏览器版 `web-src/js/00-pure.js` 原样复制，`test/00-core-sync.test.js` 校验一致性，不要手改服务端副本。
- **提醒幂等三重保障**：`job_key` 唯一索引 + 任务状态机 + 飞书消息 `uuid`。重启只重排、不重发。
- **管理员默认拒绝**：仅 `ADMIN_OPEN_IDS` 名单可访问 `/api/admin/*`，空名单 = 全员 403。
- **时区强制东八区**：`src/config.js` 内固定，服务器为 UTC 也不影响提醒时间。
- **CSRF**：`/api/*` 写操作必须带 `X-Requested-With: nexio` 头，配合 SameSite=Lax Cookie。

## 目录结构

```
├── install.sh              安装向导（生成 .env；deploy.sh 缺 .env 时自动调用）
├── nexio.sh                运维入口（verify/doctor/status/logs/backup/domain/port…）
├── ecosystem.config.cjs    PM2 配置（fork 单实例，宝塔 Node 项目也可直接选它）
├── .env.example            全部配置项注释版（install.sh 会自动生成 .env）
├── public/index.html       前端页面（独立版 HTML 复制而来，不入 git，需随部署包携带）
├── src/                    服务端源码（见上方架构图）
├── scripts/                工具：deploy 一键部署 · doctor 体检 · verify 验收 · backup 备份 · live-check 连通性 · whoami 取 open_id
├── test/                   73 项自动化测试（node:test，无需测试框架）
├── deploy/
│   ├── nginx.conf.template 无宝塔时的反代模板
│   └── legacy/             历史遗留：宝塔全局 nginx 配置副本、一次性脚本（可删）
├── data/                   SQLite 数据文件（git 忽略）
└── logs/                   运行日志（git 忽略）
```

## 快速上手

```bash
bash scripts/deploy.sh   # 一条命令：装依赖 → pm2 起进程 → 健康自检 → 自动配宝塔反代
                         # 没有 .env 时先弹安装向导（只问 3 个问题）；重复执行即升级
bash nexio.sh verify     # 部署验收，全绿即可使用
```

本地开发（不需要 MySQL 和飞书凭据也能跑测试）：

```bash
npm test                                   # 全量测试
NODE_ENV=development DB_DRIVER=sqlite npm run dev   # 本地起服务
```

## 运维速查

| 命令 | 作用 |
| --- | --- |
| `bash nexio.sh status` / `logs` | 运行状态 / 最近日志 |
| `bash nexio.sh restart` / `stop` | 重启 / 停止 |
| `bash nexio.sh doctor` | 本机体检：Node/配置/数据库/服务/凭据 |
| `bash nexio.sh verify` | 外部验收：域名/证书/页面/OAuth/机器人 |
| `bash nexio.sh backup` | 立即备份数据库（每日 03:40 计划任务同款） |
| `bash nexio.sh whoami` | 列出登录者 open_id（配管理员用） |
| `bash nexio.sh domain <地址>` | 换域名/切 http↔https（只改一处） |
| `bash nexio.sh port <端口>` | 换端口（面板反代目标同步改） |
| `bash nexio.sh test` | 给自己发一张测试卡片 |

## 升级与回滚

- **升级**：新包覆盖解压（`.env`/`data`/`logs` 不在包内不受影响）→ `bash scripts/deploy.sh && bash nexio.sh verify`。脚本幂等，已注册时走 `pm2 startOrReload` 热升级。
- **回滚**：本仓库已纳入 git，且无构建产物。`git log --oneline` 找基线 → `git checkout <commit> -- src/ scripts/` → `bash scripts/deploy.sh`。数据库结构向后兼容，无需回滚数据。
