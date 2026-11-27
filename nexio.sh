#!/usr/bin/env bash
# Nexio 课程表 · 日常运维入口（不用记 pm2 命令）
#   bash nexio.sh verify    部署验收（域名/证书/OAuth/机器人/数据库）
#   bash nexio.sh whoami    列出登录者 open_id（用于设置管理员）
#   bash nexio.sh doctor    体检，定位部署问题
#   bash nexio.sh status    看运行状态
#   bash nexio.sh logs      看最近日志
#   bash nexio.sh start     启动（含开机自启）
#   bash nexio.sh restart   重启
#   bash nexio.sh stop      停止
#   bash nexio.sh backup    立即备份数据库
#   bash nexio.sh test      给自己发一张测试卡片（需先登录过）
#   bash nexio.sh domain https://新域名   换域名/切 http 与 https（只改一处）
#   bash nexio.sh port 3009  换端口（面板反代目标同步改）
set -euo pipefail

APP_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$APP_DIR"
NAME="nexio-schedule"

# 宝塔的 Node / PM2 常不在 PATH 里，自动补上
if ! command -v node >/dev/null 2>&1; then
  for d in $(ls -d /www/server/nodejs/v* 2>/dev/null | sort -V -r); do
    [ -x "$d/bin/node" ] && export PATH="$d/bin:$PATH" && break
  done
fi
command -v node >/dev/null 2>&1 || { echo "找不到 node，请在宝塔 Node 项目里安装 v22 并设为默认"; exit 1; }

have_pm2() { command -v pm2 >/dev/null 2>&1; }

get_env() { grep -E "^$1=" .env 2>/dev/null | head -1 | cut -d= -f2- || true; }
set_env() { # set_env KEY VALUE —— 只改 .env 里这一行，改前留一份 .env.bak
  [ -f .env ] || { echo "没有 .env，请先跑 bash install.sh"; exit 1; }
  cp .env ".env.bak.$(date +%Y%m%d%H%M%S)"
  node -e '
    const fs = require("fs");
    const [k, v] = process.argv.slice(1);
    let s = fs.readFileSync(".env", "utf8");
    const re = new RegExp("^" + k.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") + "=.*$", "m");
    s = re.test(s) ? s.replace(re, () => k + "=" + v) : s.replace(/\s*$/, "") + "\n" + k + "=" + v + "\n";
    fs.writeFileSync(".env", s);
  ' "$1" "$2"
}

change_domain() {
  local new="$1" old host
  old="$(get_env PUBLIC_BASE_URL)"
  if [ -z "$new" ]; then
    echo "当前访问地址：${old:-（未配置）}"
    echo "用法：bash nexio.sh domain https://你的域名   （也可 http://）"
    exit 1
  fi
  new="$(printf '%s' "$new" | tr -d '[:space:]' | sed 's#/$##')"
  case "$new" in
    http://*|https://*) ;;
    *://*) echo "只支持 http:// 或 https://"; exit 1 ;;
    *) echo "没写协议，按 https 处理（要 http 请写成 http://域名）"; new="https://$new" ;;
  esac
  host="$(printf '%s' "$new" | sed -E 's#^https?://##; s#/.*$##')"
  case "$host" in ''|*[!A-Za-z0-9.:-]*) echo "地址不像域名：$new"; exit 1 ;; esac

  set_env PUBLIC_BASE_URL "$new"
  echo "已改：${old:-（空）} → $new（.env 已备份为 .env.bak.*）"
  cat <<EOF

还要在两处手工同步（这两个不在本机，脚本改不到）：
  ① 飞书开发者后台 → 网页应用主页   $new/
     安全设置 → 重定向 URL          $new/api/auth/oauth/callback
     改完必须重新创建版本并发布，否则老版本仍用旧地址
  ② 宝塔 → Node 项目 → 绑定域名 改成 $host
$(printf '%s' "$new" | grep -q '^https://' && echo "     https 需要重新申请该域名的证书（站点 SSL）" || echo "     http 不需要证书，SSL 可以先不开")

本机已自动重启配置。复核：bash nexio.sh verify
EOF
  if have_pm2; then pm2 restart nexio-schedule >/dev/null 2>&1 && echo "（已重启服务）"; else
    pkill -f "node .*src/index.js" >/dev/null 2>&1 || true
    mkdir -p logs
    setsid nohup node src/index.js >> logs/out.log 2>> logs/error.log < /dev/null &
    echo "（已重启服务）"
  fi
}

change_port() {
  local new="$1"
  case "$new" in ''|*[!0-9]*) echo "用法：bash nexio.sh port 3009"; echo "当前端口：$(get_env PORT)"; exit 1 ;; esac
  [ "$new" -ge 1 ] && [ "$new" -le 65535 ] || { echo "端口需在 1–65535"; exit 1; }
  node -e '
    const net = require("net");
    const s = net.createServer();
    s.once("error", () => process.exit(1));
    s.listen(Number(process.argv[1]), "127.0.0.1", () => s.close(() => process.exit(0)));
    setTimeout(() => process.exit(1), 1500);
  ' "$new" >/dev/null 2>&1 || { echo "端口 $new 已被占用，换一个"; exit 1; }

  local old; old="$(get_env PORT)"
  set_env PORT "$new"
  echo "已改端口：${old:-3000} → $new（.env 已备份）"
  cat <<EOF

还要在面板同步一处：
  宝塔 → Node 项目 → 项目端口 改成 $new，反向代理目标改成 127.0.0.1:$new
  然后 bash nexio.sh restart && bash nexio.sh verify

注：飞书回调地址与端口无关（走 80/443 的域名），不用改。
EOF
}

case "${1:-help}" in
  doctor)  exec node scripts/doctor.js ;;
  verify)  exec node scripts/verify.js ;;
  whoami)  shift; exec node scripts/whoami.js "$@" ;;
  domain)  shift; change_domain "${1:-}" ;;
  port)    shift; change_port "${1:-}" ;;
  backup)  exec bash scripts/backup.sh ;;
  test)    exec node scripts/live-check.js "${2:-}" ;;
  logs)
    if have_pm2; then exec pm2 logs "$NAME" --lines "${2:-60}"; else exec tail -n "${2:-60}" logs/out.log logs/error.log; fi ;;
  status)
    if have_pm2; then pm2 describe "$NAME" 2>/dev/null || pm2 list; else
      pgrep -af "node .*src/index.js" || echo "未在运行"
    fi
    node -e '
      const {config}=require("./src/config");
      fetch(`http://127.0.0.1:${config.port}/healthz`,{signal:AbortSignal.timeout(3000)})
        .then(r=>r.json()).then(j=>console.log("健康检查:",JSON.stringify(j)))
        .catch(()=>console.log("健康检查: 无响应"));
    ' 2>/dev/null | grep -v Warning ;;
  start)
    if have_pm2; then
      pm2 start ecosystem.config.cjs
      pm2 save
      echo "已启动。开机自启请执行一次：pm2 startup（按提示复制它输出的命令再跑一遍）"
    else
      mkdir -p logs
      setsid nohup node src/index.js >> logs/out.log 2>> logs/error.log < /dev/null &
      echo "已后台启动（未装 PM2，崩溃不会自动拉起，建议在宝塔 Node 项目里托管）"
    fi ;;
  restart)
    if have_pm2; then exec pm2 restart "$NAME"; else
      pkill -f "node .*src/index.js" || true
      exec bash "$0" start
    fi ;;
  stop)
    if have_pm2; then exec pm2 stop "$NAME"; else pkill -f "node .*src/index.js" || true; echo "已停止"; fi ;;
  *)
    sed -n '2,14p' "$0" | sed 's/^# \{0,1\}//' ;;
esac
