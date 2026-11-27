# Nexio 课程表 · 宝塔部署教程

300–500 人的飞书课表服务：飞书里打开即登录，各自一份课表；服务器在**课前 5 分钟**私聊推卡片，关页面也送达。

**流程：面板建库 → 终端跑 1 条命令（自动 pm2 + 反代，无需面板添加项目）→ 飞书后台填 2 个地址 → 跑验收。**

下文以 `kcb.154233.xyz` 为例。**域名和协议（http / https）全项目只写在一个地方**——`.env` 的 `PUBLIC_BASE_URL`。换成你的域名只改这一行，或者一条命令：`bash nexio.sh domain https://你的域名`。协议也可以随时切。数据存 **MySQL**，面板里随时能看到。

---

## 开始之前

1. 宝塔面板的 Linux 服务器（1 核 2G 够用）
2. 一个**已解析**到这台服务器的域名（A 记录指向公网 IP；国内服务器需已备案）。用 http 还是 https 都行
3. 飞书自建应用的 **App ID** 与 **App Secret**
4. Node.js **v22 或 v24**

> 这个域名是三级子域（`kcb` 属于 `154233.xyz`）。解析时**主机记录填 `kcb`**，不要填 `kcb.154233.xyz`，否则会变成 `kcb.kcb.154233.xyz`。

---

## 第 1 步 · 面板确认软件（约 2 分钟）

宝塔 → **软件商店**，确认已安装：

- **Nginx**
- **MySQL 8.0**
- **Node 项目管理**（有的版本叫 PM2 管理器）

进入 **网站 → Node 项目 → Node 版本**，确认 **v22 或 v24** 已安装并「设为默认」。

---

## 第 2 步 · 建数据库（约 1 分钟）

宝塔 → **数据库 → 添加数据库**：

| 字段 | 填写 |
| --- | --- |
| 数据库名 | `nexio` |
| 用户名 | `nexio` |
| 密码 | 点随机生成（**不用抄**，下一步会自动读到） |
| 字符集 | `utf8mb4` |
| 访问权限 | **本地服务器** |

表结构由脚本创建，这里只建空库。

---

## 第 3 步 · 上传解压（约 1 分钟）

宝塔 → **文件** → 进入 `/www/wwwroot/` → 上传 `nexio-deploy.zip` → 右键解压。

得到 `/www/wwwroot/nexio`。

> **部署包必须包含 `public/index.html`**（前端页面，287 KB 单文件）。它不入 git，若你从仓库 `git clone`，需把独立版 `Nexio课程表-Web.html` 复制为 `public/index.html`，否则页面 404（`install.sh` 会当场警告）。

---

## 第 4 步 · 终端跑一条命令（约 3 分钟）

宝塔 → **终端**：

```bash
cd /www/wwwroot/nexio && bash scripts/deploy.sh
```

首次部署（没有 `.env`）会自动进入安装向导，只需回答：

```
① 访问地址:                        ← 写 https://kcb.154233.xyz（要 http 就写 http://）
                                      只写域名也行，默认按 https
② 飞书 App ID:                      ← cli_ab8c490331789c2e
③ 飞书 App Secret（输入不回显）:     ← 粘一次
```

脚本还会自动挑一个**空闲端口**：`3000` 被别的项目占着就自动换成 `3001`、`3002`……并把它打印出来（下文用 `$PORT` 表示，请以你屏幕上显示的为准）。

**MySQL 账号会自动从宝塔面板读出来**（脚本读面板的建库记录，只认库名 `nexio` 那条），所以不会再问你密码。读不到（面板版本不同）才会让你手填用户名/密码/库名。

随后自动完成：找 Node → 装依赖 → 生成会话密钥 → 写 `.env` → 建表 → 连飞书真机自检 → 修目录权限。

出现这两行说明环境与凭据都正常：

```
✓ 已从宝塔面板读取到数据库 nexio 的账号密码，无需手填
✓ 飞书连通性自检通过
```

> 重跑安全：已有 `.env` 时回车即沿用，不会丢配置、不会让已登录的人掉线。

向导结束后 `deploy.sh` 自动接力：**装依赖 → pm2 起进程 → healthz 健康自检 → 写宝塔 Nginx 反代 → `pm2 save`**。看到「部署完成」即服务已在 PM2 监控列表里（崩溃自动拉起）。重复执行同一条命令就是升级。

---

## 第 5 步 · 确认服务托管（约 1 分钟）

```bash
pm2 list              # 应看到 nexio-schedule  status=online
bash nexio.sh status  # 健康检查 + 进程信息
```

**不需要再在面板「Node 项目」里添加项目**——反代也已由脚本写好。

> 偏好纯面板操作（零 SSH）的替代路线：网站 → Node 项目 → 添加项目，启动选项选 `ecosystem.config.cjs`、项目端口填第 4 步打印的、绑定域名填你的域名、运行用户 `www`，面板会自动生成反代。走这条路线时第 4 步只跑 `bash install.sh` 即可。

> 反代目标必须是 `127.0.0.1:项目端口`。端口对不上就是 `502/503`——`verify` 会直接点出来。

> 别开 cluster 多实例：多进程会各扫一遍定时任务，同一节课推多次。配置文件里已写死单实例。

---

## 第 6 步 · HTTPS（用 https 时做，http 可跳过）

**用 https**：站点 **SSL** → 申请免费证书（Let's Encrypt 或 LiteSSL）→ 开启**强制 HTTPS**。

**用 http**：跳过这一步，飞书后台两个地址也填 `http://`。飞书大多要求 https，如果授权页报错，回来开 SSL，再跑：

```bash
bash nexio.sh domain https://kcb.154233.xyz
```

一行切换，不用改别的。

---

## 第 7 步 · 飞书后台填两个地址（约 3 分钟）

[开发者后台](https://open.feishu.cn/app) → 你的应用：

1. **应用能力 → 网页应用**，桌面端与移动端主页都填：

```
https://kcb.154233.xyz/          ← 与你 .env 的 PUBLIC_BASE_URL 完全一致
```

2. **开发配置 → 安全设置 → 重定向 URL**，添加**两条**：

```
https://kcb.154233.xyz/api/auth/oauth/callback    ← 协议、域名、路径都不能差
https://kcb.154233.xyz/                           ← 主页地址本身；飞书内免登会校验当前页面 URL（缺失报 10236）
```

3. **权限管理**：确认 `im:message`（以应用身份发消息）已开通。
   登录用的用户信息接口基础字段无需额外权限，**不要**申请通讯录权限。

4. **版本管理与发布** → 创建版本 → 可用范围选上要用的人（300–500 人）→ 提交发布。

> 这两个地址必须与 `.env` 里的 `PUBLIC_BASE_URL` 逐字一致。改了权限或网页应用，**必须重新发布版本**才对普通用户生效。

---

## 第 8 步 · 验收（约 2 分钟）

```bash
cd /www/wwwroot/nexio && bash nexio.sh verify
```

它会真的去请求你的域名，逐项判定：

```
✓ 数据库可用（mysql）· 用户 0
✓ 本机服务在跑
✓ 域名 HTTPS 可达
✓ 证书有效，剩余 89 天
✓ 页面由本服务托管，且对外地址一致
✓ 授权跳转正常，回调地址与配置一致
✓ 机器人「个人独立课程表」令牌正常，可发消息
```

全绿 = 可以发给同事了。任何一项 `✗` 都带一行「→ 怎么修」；改完重跑，直到全绿。

最后一步是真人验证：

1. **在飞书客户端里**打开工作台 → 你的应用
2. 设置 → **云端同步** → 「使用飞书登录」→ **上传本地课表** → 打开**服务端提醒** → 「发送测试卡片」
3. 飞书收到卡片即全线打通

---

## 第 9 步 · 设置管理员（约 1 分钟，可选）

管理员权限**只由名单授予**，不存在「第一个登录的人自动成为管理员」。

```bash
cd /www/wwwroot/nexio && bash nexio.sh whoami
```

输出最近登录的人，直接复制要当管理员的那行 `open_id`：

```
  open_id                             姓名        课表  提醒  最近活动          管理员
  ou_xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx 张三        有    开    2026-11-27 18:05
```

填进 `.env`：

```ini
ADMIN_OPEN_IDS=ou_xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx
```

然后 `bash nexio.sh restart`。多人用英文逗号分隔。

**名单为空时**，所有人访问管理接口都是 403——这是故意的默认拒绝，不是故障。

---

## 出问题怎么办

```bash
bash nexio.sh doctor    # 本地体检：Node / 配置 / 数据库 / 服务 / 飞书凭据
bash nexio.sh verify    # 外部验收：域名 / 证书 / 页面归属 / OAuth / 机器人
```

`doctor` 看「这台机器对不对」，`verify` 看「外面的人能不能用」。部署阶段先 doctor 后 verify。

### 常见问题

| 现象 | 原因与处理 |
| --- | --- |
| 建表时连不上 MySQL | 用户名/密码/库名不符，或库权限不是「本地服务器」。面板里核对后重跑 `install.sh` |
| `verify` 报「HTTP 503：反向代理后面没有服务」 | 域名和证书已就绪，但后端没起，或反代目标不是 `127.0.0.1:项目端口`（端口见 `.env` 的 `PORT`）。用 `bash nexio.sh doctor` 看本机是否真的在跑 |
| `verify` 报「页面不是本服务托管」 | 反代指到了别的站点，或 `.env` 的 `PUBLIC_BASE_URL` 与实际访问域名不一致 |
| `verify` 报「redirect_uri 不一致」 | 飞书后台填的回调 URL 与上面第 7 步不完全相同（注意结尾不能多斜杠） |
| 授权页报 **20027** | `.env` 的 `OAUTH_SCOPE` 填了未开通的权限，留空即可 |
| 换令牌报 **20049** | 旧版才有的问题：当前代码已按官方文档自动把 PKCE 路由到 v2 令牌端点，正常不会再出现；若出现，多半是飞书后台重定向 URL 与 `PUBLIC_BASE_URL` 不一致，先核对第 7 步 |
| 免登报 **10236 / 10235** | 飞书后台「安全设置 → 重定向 URL」里除了回调地址，还要加上**应用主页地址本身**（如 `http://kcb.154233.xyz/`），客户端会校验当前页面 URL 是否在列表中 |
| 测试卡片报权限不足 | `im:message` 没开通，或开通后**没重新发布版本** |
| 云端同步页显示「未连接」 | 访问的地址与 `PUBLIC_BASE_URL` 不一致。页面必须由本服务托管，别的链接登录不了 |
| `whoami` 里没人 | 还没有人登录过，让管理员候选人先打开一次应用 |
| 管理接口 403 | `ADMIN_OPEN_IDS` 为空或不含该 open_id |

推送任务状态：`pending` 待发、`sent` 已送达、`failed` 待重试、`dead` 重试 5 次仍失败、`expired` 超过 10 分钟宽限期主动放弃（不补发过期提醒）。

---

## 日常维护

**每日备份**：宝塔 → 计划任务 → Shell 脚本，每天 03:40：

```bash
bash /www/wwwroot/nexio/scripts/backup.sh
```

MySQL 用一致性快照导出，存 `/www/backup/nexio/`，保留 14 天，密码不会出现在进程列表。

**升级**：上传新 zip 覆盖解压（`.env` 不在包内，不会被覆盖），然后

```bash
cd /www/wwwroot/nexio && bash scripts/deploy.sh && bash nexio.sh verify
```

重启不会丢提醒也不会重复推送：启动时重排未来 48 小时任务，已发过的课次由唯一索引挡住。

**看数据**：面板 → 数据库 → `nexio` → 管理（phpMyAdmin），`users` / `jobs` / `logs` 三张表。

---

## 附录 A · 换域名 / 换协议 / 换端口

域名只存在一处：`.env` 的 `PUBLIC_BASE_URL`。用命令改最省事：

```bash
# 换域名（http 或 https 都行，只写域名则按 https）
bash nexio.sh domain https://新域名

# 只切协议
bash nexio.sh domain http://kcb.154233.xyz
```

它会改 `.env`（改前留 `.env.bak.*`）并重启，然后打印**还需要你手工同步的两处**：

1. 飞书后台：网页应用主页、重定向 URL（改完必须重新发布版本）
2. 宝塔：Node 项目「绑定域名」改成新域名；https 要重新申请该域名证书

最后 `bash nexio.sh verify` 复核。`verify` 会比对「页面自报的地址」与配置，填错当场报出来。

**换端口**（3000 被占用、或想避开别的服务）：

```bash
bash nexio.sh port 3009
```

然后面板把「项目端口」和反代目标一起改成 `127.0.0.1:3009`，再 `bash nexio.sh restart`。
飞书回调走 80/443 的域名，与端口无关，不用改。

## 附录 B · 不想用 MySQL（可选）

```bash
cd /www/wwwroot/nexio && bash install.sh --db=sqlite
```

用 Node 自带单文件库，零安装。之后想换回 MySQL：改 `.env` 的 `DB_DRIVER=mysql` 并补齐 `MYSQL_*`，`npm run migrate` 建表（两边数据不互通，需重新上传课表）。

---

## 附录 C · 目录结构

```
/www/wwwroot/nexio
├── install.sh              安装向导（自动读面板 MySQL 账号）
├── nexio.sh                verify / whoami / doctor / status / logs / backup
├── ecosystem.config.cjs    PM2 配置（fork 单实例）
├── README.md               架构说明与运维速查
├── .env                    你的配置（权限 600，不入 git）
├── public/index.html       前端页面（由后端托管，不入 git，需随包携带）
├── src/
│   ├── index.js            服务入口
│   ├── config.js           配置解析（强制东八区）
│   ├── core/               排课引擎（与前端同一份源码）
│   ├── feishu/             令牌、OAuth、消息卡片
│   ├── routes/             auth / data / admin 接口
│   ├── scheduler.js        定时提醒
│   ├── ratelimit.js        滑动窗口限速
│   └── db/                 MySQL / SQLite 双驱动
├── scripts/
│   ├── deploy.sh           一条命令部署/升级（pm2 + 反代 + 自检）
│   ├── verify.js           部署验收
│   ├── whoami.js           管理员名单助手
│   ├── doctor.js           本地体检
│   ├── live-check.js       飞书连通性自检
│   └── backup.sh           数据库备份
├── deploy/
│   ├── nginx.conf.template 无宝塔时的反代模板（见附录 E）
│   └── legacy/             宝塔全局 nginx 配置副本等历史遗留，可整目录删除
├── data/                   SQLite 数据（git 忽略）
├── logs/                   运行日志（git 忽略）
└── test/                   73 项自动化测试
```

---

## 附录 D · 容量与安全

**限速**：飞书上限整体 50 次/秒、同一用户 5 QPS；本服务滑动窗口限 40 次/秒、单用户 4 QPS。已用 500 用户 × 2000 条提醒跑完整天的逐分钟仿真。

**幂等**：`job_key` 唯一索引 + 任务状态机 + 飞书 `uuid` 三重保障，重启与重试都不会重复推送。

**权限**：管理员只由 `ADMIN_OPEN_IDS` 授予，空名单默认全部拒绝；管理接口不接受隐式授权。

**时区**：程序强制东八区，服务器系统时区是 UTC 也不影响提醒时间。

**其他**：会话令牌 32 字节随机、库里只存 SHA-256、Cookie 为 httpOnly + SameSite=Lax；写接口强制自定义头防跨站伪造；课表上限 2 MB；并发写入用版本号乐观锁。`.env` 权限 600，服务只监听 127.0.0.1，由 Nginx 对外。

**App Secret 只存在于服务器 `.env`**，不进前端、不进 git。怀疑泄露就去开发者后台重置，改 `.env` 后 `bash nexio.sh restart`。

---

## 附录 E · 无宝塔通用部署（systemd + Nginx）

没有宝塔面板也能跑，全程 5 条命令级别的事。前提：Linux + Node ≥ 20 + MySQL 8（或 `--db=sqlite` 跳过）+ Nginx。

**1. 放置代码并安装**

```bash
sudo mkdir -p /opt && sudo cp -r nexio /opt/nexio && cd /opt/nexio
bash scripts/deploy.sh    # 一条命令：缺 .env 自动进向导（读不到面板建库记录时会问你
                          # MySQL 账号密码）→ 装依赖 → pm2 → 自检；无宝塔目录则跳过反代
                          # 免交互：--url=... 等参数见 bash install.sh --help
```

跑通到这里其实已可上线（反代用第 3 步模板）。**第 2 步是给不想用 PM2 的人的 systemd 替代方案**，二选一。

**2. 建 systemd 服务**（替代 PM2/面板，开机自启 + 崩溃拉起）

```ini
# /etc/systemd/system/nexio.service
[Unit]
Description=Nexio 飞书课表后端
After=network-online.target mysql.service

[Service]
Type=simple
User=www
WorkingDirectory=/opt/nexio
ExecStart=/usr/bin/env node src/index.js
Restart=always
RestartSec=5
Environment=NODE_ENV=production TZ=Asia/Shanghai

[Install]
WantedBy=multi-user.target
```

```bash
sudo systemctl daemon-reload && sudo systemctl enable --now nexio
curl -s http://127.0.0.1:$(grep ^PORT= .env | cut -d= -f2-)/healthz   # 应返回 {"ok":true,...}
```

> 必须单实例：`src/index.js` 自带 cron，多进程会重复推送。systemd 天然单进程，无需额外配置。

**3. 配反代**：复制 `deploy/nginx.conf.template`，替换 `{DOMAIN}`/`{PORT}` 写入 `/etc/nginx/conf.d/nexio.conf`，`sudo nginx -t && sudo nginx -s reload`。

**4. 上 https**：`sudo certbot --nginx -d 你的域名`，然后 `bash nexio.sh domain https://你的域名` 同步后端（飞书后台两个地址也要改成 https，见第 7 步）。

**5. 验收**：`bash nexio.sh verify` 全绿即完成。日常运维命令与正文完全相同（`nexio.sh` 无 PM2 时自动走 `logs/` 文件；`status/restart` 请对应改用 `systemctl`）。
