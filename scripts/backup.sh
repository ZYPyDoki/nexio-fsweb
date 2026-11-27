#!/usr/bin/env bash
# Nexio 课程表 · 数据库备份（宝塔「计划任务 → Shell 脚本」每天跑一次）
# 用法：bash /www/wwwroot/nexio/server/scripts/backup.sh
set -euo pipefail

APP_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
ENV_FILE="$APP_DIR/.env"
KEEP_DAYS="${KEEP_DAYS:-14}"
BACKUP_DIR="${BACKUP_DIR:-/www/backup/nexio}"

[ -f "$ENV_FILE" ] || { echo "找不到 $ENV_FILE"; exit 1; }
mkdir -p "$BACKUP_DIR"

# 只读取需要的键，避免 source 整个 .env 带来的副作用
get() { grep -E "^$1=" "$ENV_FILE" | head -1 | cut -d= -f2- | tr -d '\r'; }

STAMP="$(date +%Y%m%d-%H%M%S)"
DRIVER="$(get DB_DRIVER)"

if [ "$DRIVER" = "sqlite" ]; then
  SRC="$(get SQLITE_PATH)"
  case "$SRC" in /*) ;; *) SRC="$APP_DIR/$SRC" ;; esac
  [ -f "$SRC" ] || { echo "找不到 SQLite 文件 $SRC"; exit 1; }
  # 用 sqlite3 的 .backup 保证写入过程中也能拿到一致快照；没装则退化为文件复制
  if command -v sqlite3 >/dev/null 2>&1; then
    sqlite3 "$SRC" ".backup '$BACKUP_DIR/nexio-$STAMP.sqlite'"
  else
    cp "$SRC" "$BACKUP_DIR/nexio-$STAMP.sqlite"
  fi
  gzip -f "$BACKUP_DIR/nexio-$STAMP.sqlite"
  echo "已备份 $BACKUP_DIR/nexio-$STAMP.sqlite.gz"
else
  DB_HOST="$(get MYSQL_HOST)"; DB_PORT="$(get MYSQL_PORT)"
  DB_USER="$(get MYSQL_USER)"; DB_PASS="$(get MYSQL_PASSWORD)"
  DB_NAME="$(get MYSQL_DATABASE)"
  OUT="$BACKUP_DIR/nexio-$STAMP.sql"
  # 密码走临时 defaults-file，避免出现在进程列表里
  CNF="$(mktemp)"; chmod 600 "$CNF"
  printf '[client]\nhost=%s\nport=%s\nuser=%s\npassword="%s"\n' \
    "${DB_HOST:-127.0.0.1}" "${DB_PORT:-3306}" "$DB_USER" "$DB_PASS" > "$CNF"
  trap 'rm -f "$CNF"' EXIT
  mysqldump --defaults-extra-file="$CNF" --single-transaction --quick \
    --default-character-set=utf8mb4 "$DB_NAME" > "$OUT"
  gzip -f "$OUT"
  echo "已备份 $OUT.gz"
fi

find "$BACKUP_DIR" -name 'nexio-*' -type f -mtime "+$KEEP_DAYS" -delete
echo "已清理 $KEEP_DAYS 天前的备份，当前保留 $(find "$BACKUP_DIR" -name 'nexio-*' -type f | wc -l) 份"
