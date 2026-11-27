#!/usr/bin/env bash
# ============================================================
# Nexio 课程表 · 一键安装向导
#   用法：bash install.sh
#   只需回答 3 个问题（访问地址 / App ID / App Secret），其余全自动：
#   找 Node → 挑空闲端口 → 装依赖 → 生成密钥 → 写 .env → 建表 → 真机自检 → 修目录权限
#   域名与协议（http/https）只写在 .env 的 PUBLIC_BASE_URL 一处，之后用
#   bash nexio.sh domain <地址> 整体更换。
# ============================================================
set -euo pipefail

APP_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$APP_DIR"

C_G=$'\033[32m'; C_Y=$'\033[33m'; C_R=$'\033[31m'; C_B=$'\033[1m'; C_0=$'\033[0m'
say()  { printf '%s\n' "$*"; }
step() { printf '\n%s▸ %s%s\n' "$C_B" "$*" "$C_0"; }
good() { printf '%s  ✓ %s%s\n' "$C_G" "$*" "$C_0"; }
warn() { printf '%s  ! %s%s\n' "$C_Y" "$*" "$C_0"; }
die()  { printf '%s  ✗ %s%s\n' "$C_R" "$*" "$C_0" >&2; exit 1; }

# ---------- 参数（可跳过交互，便于自动化） ----------
LEGACY_DOMAIN="${NEXIO_DOMAIN:-}"
APP_ID="${NEXIO_APP_ID:-}"
APP_SECRET="${NEXIO_APP_SECRET:-}"
URL="${NEXIO_URL:-}"
LEGACY_DOMAIN=""
PORT="${NEXIO_PORT:-}"
DB_KIND="${NEXIO_DB:-}"
MY_USER="${NEXIO_MYSQL_USER:-}"
MY_PASS="${NEXIO_MYSQL_PASSWORD:-}"
MY_DB="${NEXIO_MYSQL_DATABASE:-}"
ASSUME_YES=0
for arg in "$@"; do
  case "$arg" in
    --domain=*)     LEGACY_DOMAIN="${arg#*=}" ;;
    --url=*)        URL="${arg#*=}" ;;
    --app-id=*)     APP_ID="${arg#*=}" ;;
    --app-secret=*) APP_SECRET="${arg#*=}" ;;
    --port=*)       PORT="${arg#*=}" ;;
    --db=*)         DB_KIND="${arg#*=}" ;;
    --mysql-user=*) MY_USER="${arg#*=}" ;;
    --mysql-password=*) MY_PASS="${arg#*=}" ;;
    --mysql-database=*) MY_DB="${arg#*=}" ;;
    -y|--yes)       ASSUME_YES=1 ;;
    -h|--help)
      say "用法: bash install.sh [--url=https://你的域名] [--app-id=cli_xxx] [--app-secret=xxx] \\"
      say "                       [--db=mysql|sqlite] [--mysql-user=xxx] [--mysql-password=xxx] \\"
      say "                       [--mysql-database=xxx] [--port=3000] [-y]"
      say "   --url 可写 http:// 或 https://；只写域名则默认 https。端口省略=自动挑空闲端口。"
      exit 0 ;;
    *) die "未知参数 $arg（--help 查看用法）" ;;
  esac
done

say "${C_B}Nexio 课程表 · 安装向导${C_0}"
say "目录：$APP_DIR"

# ---------- 1. 找 Node（宝塔的 Node 常不在 PATH 里） ----------
step "1/6 检查 Node.js（需 ≥ 22，v24 同样支持）"
NODE_BIN=""
pick_node() {
  local cand="$1"
  [ -x "$cand" ] || return 1
  local major
  major="$("$cand" -p 'process.versions.node.split(".")[0]' 2>/dev/null || echo 0)"
  [ "$major" -ge 22 ] 2>/dev/null || return 1
  NODE_BIN="$cand"; return 0
}
if command -v node >/dev/null 2>&1 && pick_node "$(command -v node)"; then :; else
  # 宝塔安装目录：挑版本号最大的一个
  for d in $(ls -d /www/server/nodejs/v* 2>/dev/null | sort -V -r); do
    if pick_node "$d/bin/node"; then break; fi
  done
fi
[ -n "$NODE_BIN" ] || die "没找到 Node 22+（v22 / v24 均可）。请在宝塔「网站 → Node 项目 → Node 版本」安装并设为默认，然后重跑本脚本。"
NODE_DIR="$(dirname "$NODE_BIN")"
export PATH="$NODE_DIR:$PATH"
good "Node $("$NODE_BIN" -v)  ($NODE_BIN)"

# ---------- 1.5 挑一个空闲端口（3000 常被别的 Node 项目占着） ----------
port_free() {
  "$NODE_BIN" -e '
    const net = require("net");
    const s = net.createServer();
    s.once("error", () => process.exit(1));
    s.listen(Number(process.argv[1]), "127.0.0.1", () => s.close(() => process.exit(0)));
    setTimeout(() => process.exit(1), 1500);
  ' "$1" >/dev/null 2>&1
}
if [ -z "$PORT" ]; then
  if port_free 3000; then PORT=3000; else
    warn "3000 端口已被占用（多半是另一个 Node 项目），自动换一个"
    PORT=""
    for p in $(seq 3001 3030); do
      if port_free "$p"; then PORT="$p"; break; fi
    done
    [ -n "$PORT" ] || die "3001–3030 都被占用，请用 --port= 指定一个空闲端口"
  fi
else
  case "$PORT" in ''|*[!0-9]*) die "--port 必须是数字" ;; esac
  port_free "$PORT" || die "端口 $PORT 已被占用，请换一个：bash install.sh --port=其他端口"
fi
good "服务端口 $PORT（反代目标就是 127.0.0.1:$PORT）"

# ---------- 2. 问答 ----------
step "2/6 填写访问地址与应用信息"
# 提示语必须走 stderr：ask 的返回值是被 $(...) 捕获的，写 stdout 会把提示文字一起吞进变量
ask() { # ask <提示> <当前值> <是否隐藏>；有默认值时空回车即沿用
  local prompt="$1" cur="$2" secret="${3:-0}" input="" rc=0
  if [ "$ASSUME_YES" = "1" ]; then
    [ -n "$cur" ] || die "非交互模式缺少：$prompt（请用命令行参数提供）"
    printf '%s' "$cur"; return
  fi
  while :; do
    if [ -n "$cur" ]; then printf '%s（直接回车沿用已有值）: ' "$prompt" >&2
    else printf '%s: ' "$prompt" >&2; fi
    input=""
    if [ "$secret" = "1" ]; then read -rs input; rc=$?; printf '\n' >&2; else read -r input; rc=$?; fi
    # 读不到（管道结束 / Ctrl+D）就别死循环
    [ "$rc" -eq 0 ] || die "输入流已结束。无人值守请用：bash install.sh -y --url=... --app-id=... --app-secret=..."
    [ -n "$input" ] || input="$cur"
    [ -n "$input" ] && { printf '%s' "$input"; return; }
    printf '  这一项不能空，请再输一次\n' >&2
  done
}

OLD_URL=""; OLD_ID=""; OLD_SECRET=""
if [ -f .env ]; then
  warn "检测到已有 .env，回车即沿用原值，不会丢失配置"
  OLD_URL="$(grep -E '^PUBLIC_BASE_URL=' .env | head -1 | cut -d= -f2- | sed 's#/$##' || true)"
  OLD_ID="$(grep -E '^FEISHU_APP_ID=' .env | head -1 | cut -d= -f2- || true)"
  OLD_SECRET="$(grep -E '^FEISHU_APP_SECRET=' .env | head -1 | cut -d= -f2- || true)"
fi

[ -n "$URL" ] || URL="$(ask '① 访问地址（例：https://kcb.154233.xyz，也可 http://，或只写域名）' "$OLD_URL")"
[ -n "$APP_ID" ]     || APP_ID="$(ask '② 飞书 App ID（开发者后台→凭证与基础信息）' "$OLD_ID")"
[ -n "$APP_SECRET" ] || APP_SECRET="$(ask '③ 飞书 App Secret（输入不回显）' "$OLD_SECRET" 1)"

# 只写了域名 → 默认 https；写了 http:// 就照用（之后要换，bash nexio.sh domain 一处改）
[ -n "$LEGACY_DOMAIN" ] && [ -z "$URL" ] && URL="https://$LEGACY_DOMAIN"
URL="$(printf '%s' "$URL" | tr -d '[:space:]' | sed 's#/$##')"
case "$URL" in
  http://*|https://*) ;;
  *://*) die "只支持 http:// 或 https://，收到：$URL" ;;
  *)     URL="https://$URL"; warn "没写协议，按 https 处理（想用 http 就写 http://域名）" ;;
esac
DOMAIN="$(printf '%s' "$URL" | sed -E 's#^https?://##; s#/.*$##')"
APP_ID="$(printf '%s' "$APP_ID" | tr -d '[:space:]')"
APP_SECRET="$(printf '%s' "$APP_SECRET" | tr -d '[:space:]')"

[ -n "$DOMAIN" ]     || die "域名不能为空"
[ -n "$APP_ID" ]     || die "App ID 不能为空"
[ -n "$APP_SECRET" ] || die "App Secret 不能为空"
case "$APP_ID" in cli_*) ;; *) warn "App ID 通常以 cli_ 开头，请确认没填错" ;; esac
printf '%s' "$DOMAIN" | grep -qE '^[A-Za-z0-9.-]+(:[0-9]+)?$' || die "地址格式不对：$URL"
good "访问地址 $URL"

# ---------- 3. 依赖 ----------
step "3/6 安装依赖"
if [ -d node_modules ] && [ "$ASSUME_YES" != "1" ]; then
  good "node_modules 已存在，跳过（要重装请先删除该目录）"
else
  if [ -f package-lock.json ]; then
    npm ci --omit=dev --no-audit --fund=false 2>/dev/null || npm install --omit=dev --no-audit --fund=false
  else
    npm install --omit=dev --no-audit --fund=false || {
      warn "默认源失败，改用国内镜像重试"
      npm install --omit=dev --no-audit --fund=false --registry=https://registry.npmmirror.com
    }
  fi
  good "依赖就绪"
fi

# ---------- 4. 数据库 + 写配置 ----------
step "4/6 选择数据库并生成配置"
OLD_DRIVER=""; OLD_MY_USER=""; OLD_MY_PASS=""; OLD_MY_DB=""
if [ -f .env ]; then
  OLD_DRIVER="$(grep -E '^DB_DRIVER=' .env | head -1 | cut -d= -f2- || true)"
  OLD_MY_USER="$(grep -E '^MYSQL_USER=' .env | head -1 | cut -d= -f2- || true)"
  OLD_MY_PASS="$(grep -E '^MYSQL_PASSWORD=' .env | head -1 | cut -d= -f2- || true)"
  OLD_MY_DB="$(grep -E '^MYSQL_DATABASE=' .env | head -1 | cut -d= -f2- || true)"
fi

# 宝塔面板把建库时的账号密码记在自己的库里，能读到就不用再手抄一遍
BT_PANEL_DB="${BT_PANEL_DB_PATH:-/www/server/panel/data/default.db}"
read_bt_mysql() {
  [ -f "$BT_PANEL_DB" ] || return 0
  "$NODE_BIN" --no-warnings -e '
    const path = process.argv[1];
    let db = null;
    try { db = new (require("node:sqlite").DatabaseSync)(path, { readOnly: true }); }
    catch { try { db = new (require("node:sqlite").DatabaseSync)(path); } catch { process.exit(0); } }
    try {
      const cols = db.prepare("PRAGMA table_info(databases)").all().map((c) => c.name);
      const pick = (...n) => n.find((x) => cols.includes(x));
      const cName = pick("name"), cUser = pick("username"), cPass = pick("password");
      if (!cName || !cUser || !cPass) process.exit(0);
      const rows = db.prepare(`SELECT ${cName} AS n, ${cUser} AS u, ${cPass} AS p FROM databases`).all();
      // 只认库名或用户名命中 nexio 的那条，避免把别的库填进来
      const hit = rows.find((r) => r.n === "nexio") || rows.find((r) => r.u === "nexio");
      if (hit && hit.p) process.stdout.write(`${hit.n}|${hit.u}|${hit.p}`);
    } catch { /* 面板结构不同就静默放弃 */ }
  ' "$BT_PANEL_DB" 2>/dev/null || true
}

if [ -z "$DB_KIND" ]; then
  if [ -n "$OLD_DRIVER" ]; then
    DB_KIND="$OLD_DRIVER"
  elif (exec 3<>/dev/tcp/127.0.0.1/3306) 2>/dev/null; then
    DB_KIND="mysql"
  else
    DB_KIND="sqlite"
  fi
  say "  检测到数据库环境：$DB_KIND（可用 --db= 指定）"
fi
case "$DB_KIND" in mysql|sqlite) ;; *) die "--db 只能是 mysql 或 sqlite" ;; esac

if [ "$DB_KIND" = "mysql" ]; then
  say "  使用 MySQL（数据在面板「数据库」里，可随时用 phpMyAdmin 看）"
  if [ -z "$MY_PASS" ] && [ -z "$OLD_MY_PASS" ]; then
    BT_ROW="$(read_bt_mysql)"
    if [ -n "$BT_ROW" ]; then
      MY_DB="${BT_ROW%%|*}"; BT_REST="${BT_ROW#*|}"
      MY_USER="${BT_REST%%|*}"; MY_PASS="${BT_REST#*|}"
      good "已从宝塔面板读取到数据库 nexio 的账号密码，无需手填"
    fi
  fi
  [ -n "$MY_USER" ] || MY_USER="$(ask '  MySQL 用户名（宝塔建库时填的）' "${OLD_MY_USER:-nexio}")"
  [ -n "$MY_PASS" ] || MY_PASS="$(ask '  MySQL 密码（输入不回显）' "$OLD_MY_PASS" 1)"
  [ -n "$MY_DB" ]   || MY_DB="$(ask '  MySQL 数据库名' "${OLD_MY_DB:-nexio}")"
  [ -n "$MY_PASS" ] || die "MySQL 密码不能为空；如果还没建库，先去面板「数据库」建一个，或加 --db=sqlite"
  [ -n "$MY_USER" ] || die "MySQL 用户名不能为空"
  [ -n "$MY_DB" ] || die "MySQL 库名不能为空"
  good "MySQL 库 $MY_DB · 用户 $MY_USER"
else
  good "使用内置 SQLite（单文件，零安装；备份即拷一个文件）"
fi

SESSION_SECRET="$(grep -E '^SESSION_SECRET=' .env 2>/dev/null | head -1 | cut -d= -f2- || true)"
if [ -z "$SESSION_SECRET" ]; then
  SESSION_SECRET="$("$NODE_BIN" -e 'console.log(require("crypto").randomBytes(32).toString("hex"))')"
  good "已自动生成会话密钥"
else
  good "沿用已有会话密钥（登录态不会失效）"
fi

umask 077
cat > .env <<EOF
# 由 install.sh 生成 · 含密钥，勿外传
FEISHU_APP_ID=$APP_ID
FEISHU_APP_SECRET=$APP_SECRET
# 域名与协议只写这一处；换域名/换 http-https 用 bash nexio.sh domain <新地址>
PUBLIC_BASE_URL=$URL
SESSION_SECRET=$SESSION_SECRET

__DB_BLOCK__

HOST=127.0.0.1
PORT=$PORT
TRUST_PROXY=1

REMINDER_LEAD_MINUTES=5
REMINDER_HORIZON_HOURS=48
REMINDER_GRACE_MINUTES=10
REMINDER_MAX_ATTEMPTS=5
REMINDER_KEEP_DAYS=14
REMINDER_ALL_SCHEDULES=0
SEND_QPS_GLOBAL=40
SEND_QPS_PER_USER=4

# 留空 = 暂不授予任何人管理员权限（用 bash nexio.sh whoami 取 open_id 后填这里）
ADMIN_OPEN_IDS=
OAUTH_PKCE=1
OAUTH_SCOPE=

TZ=Asia/Shanghai
LOG_LEVEL=info
EOF
# 把数据库配置块替换成实际选择
if [ "$DB_KIND" = "mysql" ]; then
  DB_BLOCK="DB_DRIVER=mysql
MYSQL_HOST=127.0.0.1
MYSQL_PORT=3306
MYSQL_USER=$MY_USER
MYSQL_PASSWORD=$MY_PASS
MYSQL_DATABASE=$MY_DB"
else
  DB_BLOCK="DB_DRIVER=sqlite
SQLITE_PATH=./data/nexio.sqlite"
fi
"$NODE_BIN" -e '
  const fs=require("fs");
  const p=".env";
  const block=process.argv[1];
  fs.writeFileSync(p, fs.readFileSync(p,"utf8").replace("__DB_BLOCK__", block));
' "$DB_BLOCK"

chmod 600 .env
mkdir -p data logs public
good ".env 已写入（权限 600）"

[ -f public/index.html ] || warn "public/index.html 缺失，页面将无法访问；请确认部署包完整"

# ---------- 5. 建表 + 自检 ----------
step "5/6 建表并连接飞书自检"
if ! "$NODE_BIN" --no-warnings src/db/migrate.js; then
  if [ "$DB_KIND" = "mysql" ]; then
    die "建表失败：连不上 MySQL。请核对用户名/密码/库名（面板「数据库」里可见），确认该库的访问权限是「本地服务器」"
  else
    die "建表失败：检查 data/ 目录是否对运行用户可写"
  fi
fi
if "$NODE_BIN" --no-warnings scripts/live-check.js; then
  good "飞书连通性自检通过"
else
  warn "自检未全绿：多半是 App Secret 有误或服务器无法访问 open.feishu.cn"
  warn "可稍后重跑：node scripts/live-check.js"
fi

# ---------- 6. 目录权限（宝塔默认以 www 运行） ----------
step "6/6 目录权限"
if id www >/dev/null 2>&1; then
  chown -R www:www "$APP_DIR" 2>/dev/null && good "已交给 www 用户（宝塔 Node 项目默认运行用户）" \
    || warn "chown 失败，请用 root 重跑或手动 chown -R www:www $APP_DIR"
else
  warn "未发现 www 用户，跳过（非宝塔环境属正常）"
fi

# ---------- 完成 ----------
cat <<EOF

${C_G}${C_B}安装完成。${C_0}剩下两步在面板点一下就好：

${C_B}① 宝塔 → 网站 → Node 项目 → 添加项目${C_0}
   项目目录    $APP_DIR
   启动选项    配置文件 → ecosystem.config.cjs
   Node 版本   v22 或 v24（你已装的那版）
   项目端口    $PORT          ← 必须跟这一致，反代目标就是 127.0.0.1:$PORT
   绑定域名    $DOMAIN        ← 填了会自动生成反向代理，不用再单独配
   运行用户    www
EOF
if printf '%s' "$URL" | grep -q '^https://'; then
cat <<EOF
   提交后到该站点 SSL 里申请免费证书并开启强制 HTTPS。

${C_B}② 飞书开发者后台${C_0}（两处，必须与下面的地址逐字一致）
   网页应用主页        $URL/
   安全设置→重定向URL  $URL/api/auth/oauth/callback
   然后创建版本并发布，可用范围选上要用的人。
EOF
else
cat <<EOF
   当前用的是 http，SSL 这一步可以先跳过；飞书后台两个地址也填 http。
   若飞书不接受 http 回调（授权页报错），回来开 SSL 并跑一次：
     bash nexio.sh domain https://$DOMAIN

${C_B}② 飞书开发者后台${C_0}（两处，必须与下面的地址逐字一致）
   网页应用主页        $URL/
   安全设置→重定向URL  $URL/api/auth/oauth/callback
   然后创建版本并发布，可用范围选上要用的人。
EOF
fi
cat <<EOF

${C_B}③ 验证${C_0}
   在飞书里打开应用 → 设置 → 云端同步 → 上传课表 → 打开提醒开关
   → 点「发送测试卡片」，飞书收到即全线打通。
   管理员权限由名单授予：bash nexio.sh whoami 取自己的 open_id，填进 .env 的 ADMIN_OPEN_IDS 再 restart。

换域名 / 换协议：  bash nexio.sh domain https://新地址   ← 只改一处，其余自动跟上
换端口：          bash nexio.sh port 3009               ← 面板反代目标同步改成新端口
验收：      bash nexio.sh verify      ← 部署完成后跑，逐项给出「过 / 待办」
设管理员：  bash nexio.sh whoami      ← 列出登录者 open_id，填进 .env 的 ADMIN_OPEN_IDS
日常运维：  bash nexio.sh doctor | status | logs | restart | backup
EOF
