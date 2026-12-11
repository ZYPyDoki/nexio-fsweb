# Nexio 课程表 · 飞书后端

300–500 人规模的多用户课程表服务：飞书内免登进入，每人一份课表，服务器在课前定时私聊推送飞书卡片。Fastify 5 + MySQL 8（可选 SQLite），Node ≥ 20，无框架魔法，零外部服务依赖。

**部署**：见 [DEPLOY-宝塔.md](DEPLOY-宝塔.md)（宝塔面板一键向导）或其附录 E（无宝塔通用部署）。
**运维**：所有日常操作走一条入口 `bash nexio.sh <命令>`，见下方速查。

---

## 架构

```
飞书客户端 ──OAuth免登──▶ ┌────────────────────────────────────────┐
                         │  Fastify (127.0.0.1:PORT，Nginx 反代对外) │
浏览器 ──/ 静态页────────▶ │  routes/  auth · data · edu · admin     │
                         │    │        │       │                    │
                         │  session  scheduler  ratelimit           │
                         │  (Cookie  (课前提醒   (滑动窗口           │
                         │   +乐观锁)  队列)      40/s · 4/s)        │
                         │    │        │                            │
                         │  feishu/  core/    edu/                  │
                         │  令牌/OAuth 排课引擎  强智教务适配器       │
                         │    │        (与前端同源)  (归一化+吊销)   │
                         │    │                                     │
                         │  db/  MySQL ⇄ SQLite 双驱动              │
                         │       users · jobs · logs · edu_imports  │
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
- **教务导入零凭据留存**：前端本地算 MD5（明文密码不出浏览器），服务端只用它登录一次，抓完课表立即吊销令牌；数据库、日志、错误信息都不含密码摘要与令牌。详见下方「教务导入」。

## 目录结构

```
├── install.sh              安装向导（生成 .env；deploy.sh 缺 .env 时自动调用）
├── nexio.sh                运维入口（verify/doctor/status/logs/backup/domain/port…）
├── ecosystem.config.cjs    PM2 配置（fork 单实例，宝塔 Node 项目也可直接选它）
├── .env.example            全部配置项注释版（install.sh 会自动生成 .env）
├── public/index.html       前端页面（独立版单文件，已纳入 git，克隆即可部署）
├── src/                    服务端源码（见上方架构图）
├── scripts/                工具：deploy 一键部署 · doctor 体检 · verify 验收 · backup 备份 · live-check 连通性 · whoami 取 open_id
├── test/                   189 项自动化测试（无第三方框架，`node test/run.js`）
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

## 教务导入（强智教务系统）

设置 → 数据 → **教务导入**。输入学号与教务密码，服务器代为登录学校教务系统并抓取整学期课表，导入后自动备份到云端并绑定飞书账号；换设备只需登录飞书即可恢复，不需要再登录教务系统。

**必须先登录飞书**（课表与导入记录都绑定 `open_id`），且**导入请求必须走 HTTPS**——密码摘要等同密码，明文传输会被截获重放；通过 http 访问时接口直接返回 403。

导入内容：课程（名称/教师/教室/星期/节次）、逐周实际出勤周（自动反映调课停课）、节次时间表（决定提醒时间）、开学日期、总周数、校历节假日。

安全边界：

- 明文密码只在浏览器本地做 MD5，不上传；服务端拿到的摘要只用于一次登录调用，返回即丢弃。
- 登录拿到的 `access_token` / `refresh_token` 只存在于单次请求的局部变量，抓取结束后立即调用教务系统的吊销接口。
- 数据库只存学期、课程数与导入载荷（`edu_imports` 表无任何凭据列）；审计日志经脱敏，不含摘要与令牌。
- 限流防撞库与防锁号：每用户 10 分钟最多 3 次导入，连续失败 5 次冷却 30 分钟，全局并发上限 2；登录失败不自动重试（避免把学生账号锁死）。
- 只调用查询接口，不触碰选课/调课/评价等写接口。

配置（`.env`，均可省略用默认值）：

| 变量 | 默认 | 说明 |
| --- | --- | --- |
| `EDU_BASE_URL` | `https://zhxy.gzgmzyxy.cn` | 教务系统 API 地址，换学校只改这里 |
| `EDU_TIMEOUT_MS` / `EDU_LOGIN_TIMEOUT_MS` | `10000` / `5000` | 单次请求 / 登录超时 |
| `EDU_CONCURRENCY` / `EDU_GAP_MS` | `3` / `200` | 逐周抓取并发与起始间隔 |
| `EDU_MAX_WEEKS` | `30` | 单学期最多抓取周数 |
| `EDU_IMPORT_PER_WINDOW` / `EDU_WINDOW_MS` | `3` / `600000` | 每用户窗口内导入次数与窗口时长 |
| `EDU_MAX_FAILS` / `EDU_COOLDOWN_MS` | `5` / `1800000` | 连续登录失败次数与冷却时长 |
| `EDU_MAX_CONCURRENT` | `2` | 全局同时导入上限 |
| `EDU_REQUIRE_HTTPS` | `1` | 仅本地联调可设 `0` |

学校若开启图形验证码，接口返回 409 与验证码图片，页面会提示输入后重试。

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
