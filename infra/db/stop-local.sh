#!/usr/bin/env bash
# إيقاف PostgreSQL المحلي إيقافاً نظيفاً (البيانات تبقى في مجلدها).
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
PGBIN="${PGBIN:-/usr/lib/postgresql/16/bin}"
DATA="${PGDATA_LOCAL:-/var/lib/postgresql/yemen-market-data}"
if runuser -u postgres -- "$PGBIN/pg_ctl" -D "$DATA" status >/dev/null 2>&1; then
  runuser -u postgres -- "$PGBIN/pg_ctl" -D "$DATA" -m fast -w stop
  echo "PostgreSQL stopped"
else
  echo "PostgreSQL is not running"
fi
