cat > /root/go.sh <<'SH'
#!/bin/bash
# 启动 Nexio + 给域名建一条 80 反代 + 验收
set -uo pipefail
APP=/www/wwwroot/nexio
VHOST=/www/server/panel/vhost/nginx
cd "$APP" || { echo "没有 $APP"; exit 1; }

PORT=$(grep -E '^PORT=' .env | cut -d= -f2-)
DOMAIN=$(grep -E '^PUBLIC_BASE_URL=' .env | cut -d= -f2- | sed -E 's#^https?://##; s#/.*$##')
[ -n "$PORT" ] && [ -n "$DOMAIN" ] || { echo "读不到 .env 的 PORT / PUBLIC_BASE_URL"; exit 1; }
echo "端口 $PORT  域名 $DOMAIN"

echo "== 1. 启动服务 =="
if curl -sf -m 3 "http://127.0.0.1:$PORT/healthz" >/dev/null; then
  echo "✓ 已在运行"
else
  bash nexio.sh start
  sleep 3
fi
curl -s -m 5 "http://127.0.0.1:$PORT/healthz" || { echo "✗ 没起来，看日志："; tail -20 logs/error.log 2>/dev/null; exit 1; }
echo

echo "== 2. 写反代 =="
CONF="$VHOST/$DOMAIN.conf"
[ -f "$CONF" ] && cp "$CONF" "$CONF.bak.$(date +%s)" && echo "旧配置已备份"
cat > "$CONF" <<CONF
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
nginx -t && nginx -s reload || { echo "✗ nginx 没过，删掉 $CONF 即可回滚"; exit 1; }
echo

echo "== 3. 本机带 Host 头访问（绕过 DNS）=="
curl -s -m 5 -H "Host: $DOMAIN" http://127.0.0.1/healthz; echo

echo "== 4. 验收 =="
bash nexio.sh verify
SH
bash /root/go.sh
