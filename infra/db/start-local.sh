#!/usr/bin/env bash
# تشغيل PostgreSQL المحلي (ثنائيات apt، بيانات /var/lib/postgresql).
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
PGBIN="${PGBIN:-/usr/lib/postgresql/16/bin}"
DATA="${PGDATA_LOCAL:-/var/lib/postgresql/yemen-market-data}"
SOCK="${PGSOCK_LOCAL:-/var/lib/postgresql/yemen-market-sock}"
LOG="/var/lib/postgresql/yemen-market.log"
PORT="${PGPORT_LOCAL:-54329}"
mkdir -p "$SOCK"
chown postgres:postgres "$SOCK" 2>/dev/null || true
if runuser -u postgres -- "$PGBIN/pg_ctl" -D "$DATA" status >/dev/null 2>&1; then
  echo "PostgreSQL already running (port $PORT)"
  exit 0
fi
runuser -u postgres -- "$PGBIN/pg_ctl" -D "$DATA" -l "$LOG" \
  -o "-p $PORT -k $SOCK -c listen_addresses=127.0.0.1" -w start
echo "PostgreSQL started on 127.0.0.1:$PORT (data: $DATA)"
