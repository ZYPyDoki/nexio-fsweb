#!/usr/bin/env bash
# ============================================================
# scripts/deploy.sh · Nexio 一条命令部署 / 升级（宝塔或任意 Linux）
#   用法：cd /www/wwwroot/nexio && bash scripts/deploy.sh [--no-nginx]
#
# 全程无需在宝塔「Node 项目」面板添加项目：
#   查 Node → 装 pm2(若无) → 装依赖 → .env 缺失自动进向导 →
#   接管裸跑进程 → pm2 启动 → healthz 自检 → 自动写宝塔反代 → pm2 save
# 可覆盖：APP_DIR、NPM_REGISTRY、PM2_NAME
# 回滚：本项目无构建产物，源码回滚用 git（见 README「升级与回滚」）。
# ============================================================
set -euo pipefail

APP_DIR="${APP_DIR:-$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)}"
NPM_REGISTRY="${NPM_REGISTRY:-https://registry.npmmirror.com}"
PM2_NAME="${PM2_NAME:-nexio-schedule}"
DO_NGINX=1

cd "$APP_DIR"
for arg in "$@"; do
  case "$arg" in
    --no-nginx) DO_NGINX=0 ;;
    -h|--help)  sed -n '2,12p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) echo "未知参数 $arg（--help 查看用法）"; exit 1 ;;
  esac
done
echo "==> 部署目录：$APP_DIR"

# ---------- 1. 环境自检 ----------
# 宝塔装的 Node 常不在 PATH 里，自动补
if ! command -v node >/dev/null 2>&1; then
  for d in $(ls -d /www/server/nodejs/v* 2>/dev/null | sort -V -r); do
    [ -x "$d/bin/node" ] && export PATH="$d/bin:$PATH" && break
  done
fi
command -v node >/dev/null 2>&1 || { echo "✗ 未找到 node。宝塔「软件商店 → Node.js 版本管理」装 v22 后重试。"; exit 1; }
NODE_MAJOR="$(node -p 'process.versions.node.split(".")[0]')"
[ "$NODE_MAJOR" -ge 20 ] || { echo "✗ Node 版本过低（当前 $(node -v)），需要 ≥ 20（推荐 22）。"; exit 1; }
echo "✓ Node $(node -v)"

if [ ! -f .env ]; then
  echo "==> 没有 .env，进入安装向导（约 3 分钟，只问 3 个问题）"
  bash install.sh
fi
PORT="$(grep -E '^PORT=' .env | head -1 | cut -d= -f2-)"
DOMAIN="$(grep -E '^PUBLIC_BASE_URL=' .env | head -1 | cut -d= -f2- | sed -E 's#^https?://##; s#/.*$##')"
[ -n "$PORT" ] || { echo "✗ .env 里读不到 PORT"; exit 1; }
echo "✓ 配置就绪：端口 $PORT，域名 ${DOMAIN:-（未配域名）}"

# ---------- 2. pm2（没有就装，只需一次） ----------
if ! command -v pm2 >/dev/null 2>&1; then
  echo "==> 未安装 pm2，正在全局安装"
  npm install -g pm2 --registry "$NPM_REGISTRY" >/dev/null 2>&1 || npm install -g pm2 --registry "$NPM_REGISTRY"
fi
echo "✓ pm2 $(pm2 -v)"

# ---------- 3. 运行依赖（6 个包，几十秒） ----------
echo "==> 安装依赖"
npm ci --omit=dev --no-audit --no-fund --registry "$NPM_REGISTRY" >/dev/null
echo "✓ 依赖就绪"
mkdir -p logs data

# ---------- 4. 交给 pm2 托管（接管裸跑进程 / 热升级） ----------
if ! command -v pm2 >/dev/null 2>&1; then echo "内部错误：pm2 丢失"; exit 1; fi
if ! pm2 describe "$PM2_NAME" >/dev/null 2>&1; then
  # 未注册过：先停掉可能存在的裸跑进程，避免两个进程抢端口
  pkill -f "node .*src/index.js" >/dev/null 2>&1 || true
  sleep 1
fi
pm2 startOrReload ecosystem.config.cjs --update-env >/dev/null
pm2 save >/dev/null 2>&1 || true
echo "✓ 已交给 pm2（列表里名为 $PM2_NAME）"

# ---------- 5. 健康自检（20 秒内必须就绪，否则打日志退出） ----------
echo "==> 等待服务就绪"
READY=0
for _ in $(seq 1 40); do
  curl -sf -m 2 "http://127.0.0.1:$PORT/healthz" >/dev/null 2>&1 && { READY=1; break; }
  sleep 0.5
done
if [ "$READY" -ne 1 ]; then
  echo "✗ 服务未在 20 秒内就绪，最近日志："
  pm2 logs "$PM2_NAME" --lines 30 --nostream 2>/dev/null || tail -30 logs/error.log 2>/dev/null || true
  exit 1
fi
echo "✓ 健康检查通过：$(curl -s -m 3 "http://127.0.0.1:$PORT/healthz")"

# ---------- 6. 宝塔 Nginx 反代（检测到面板目录才做，--no-nginx 跳过） ----------
VHOST=/www/server/panel/vhost/nginx
if [ "$DO_NGINX" -eq 1 ] && [ -n "$DOMAIN" ] && [ -d "$VHOST" ]; then
  CONF="$VHOST/$DOMAIN.conf"
  BAK=""
  [ -f "$CONF" ] && { BAK="$CONF.bak.$(date +%s)"; cp "$CONF" "$BAK"; }
  # 某些执行环境会注入 LD_LIBRARY_PATH，污染宝塔 nginx 的库解析，这里显式剥离
  NGX() { env -u LD_LIBRARY_PATH nginx "$@"; }
  if cat > "$CONF" <<CONF
server {
    listen 80;
    server_name $DOMAIN;
    access_log /www/wwwlogs/$DOMAIN.log;
    location / {
        proxy_pass http://127.0.0.1:$PORT;
        proxy_http_version 1.1;
        proxy_set_header Host \$host;
        proxy_set_header X-Real-IP \$remote_addr;
        proxy_set_header X-Forwarded-For \$proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto \$scheme;
        proxy_set_header Upgrade \$http_upgrade;
        proxy_set_header Connection \$connection_upgrade;
    }
}
CONF
  then
    if NGX -t >/dev/null 2>&1 && NGX -s reload >/dev/null 2>&1; then
      echo "✓ 反代已就绪：$DOMAIN → 127.0.0.1:$PORT${BAK:+（旧配置备份 $(basename "$BAK")）}"
    else
      [ -n "$BAK" ] && mv "$BAK" "$CONF" || rm -f "$CONF"
      NGX -s reload >/dev/null 2>&1 || true
      echo "! 反代配置未生效（多半是该域名已有面板站点），已还原；请在面板站点里把反代目标指到 127.0.0.1:$PORT"
    fi
  else
    [ -n "$BAK" ] && mv "$BAK" "$CONF" || rm -f "$CONF"
    echo "! 无法写 $CONF（权限不足），请用 root 重跑或在面板站点里手动反代到 127.0.0.1:$PORT"
  fi
fi

# ---------- 7. 完成 ----------
echo ""
echo "================================================"
echo " 部署完成（$(date '+%F %T')）"
echo " PM2：pm2 logs $PM2_NAME --lines 50"
echo " 本机：http://127.0.0.1:$PORT/healthz"
[ -n "$DOMAIN" ] && echo " 域名：http://$DOMAIN（https 请面板申请证书后 bash nexio.sh domain https://$DOMAIN）"
echo " 验收：bash nexio.sh verify"
echo " 提醒：飞书后台的主页与回调地址须与 PUBLIC_BASE_URL 逐字一致（见部署文档第 7 步）"
echo "================================================"
