#!/usr/bin/env bash
# إعداد قاعدة PostgreSQL المحلية (DB-7: مصدر الحقيقة الوحيد):
# - مجلد بيانات داخل مساحة العمل .local/postgres-data (يبقى معها، مرتبط بـ PG16)
# - مستخدم ترحيل/مالك ومستخدم تطبيق بأقل صلاحيات، كلمات مرور عشوائية
#   تُكتب في services/api/.env فقط (600) ولا تُطبع أبداً.
# آمن لإعادة التشغيل: لا يحذف بيانات قائمة.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
PGBIN="${PGBIN:-/usr/lib/postgresql/16/bin}"
DATA="${PGDATA_LOCAL:-/var/lib/postgresql/yemen-market-data}"
SOCK="${PGSOCK_LOCAL:-/var/lib/postgresql/yemen-market-sock}"
PORT="${PGPORT_LOCAL:-54329}"
ENV_FILE="$ROOT/services/api/.env"

test -x "$PGBIN/initdb" || { echo "PostgreSQL binaries not found at $PGBIN" >&2; exit 1; }
mkdir -p "$ROOT/.local" "$SOCK"
chown postgres:postgres "$SOCK"

if [ ! -s "$DATA/PG_VERSION" ]; then
  mkdir -p "$DATA"
  chown postgres:postgres "$DATA"
  chmod 700 "$DATA"
  runuser -u postgres -- "$PGBIN/initdb" -D "$DATA" \
    --encoding=UTF8 --locale=C.UTF-8 --auth-local=peer --auth-host=scram-sha-256 \
    >/dev/null
  echo "Initialized PostgreSQL data directory"
fi

"$ROOT/infra/db/start-local.sh"

# كلمات المرور: تُولّد مرة وتُحفظ في .env المحلي فقط.
if [ -f "$ENV_FILE" ] && grep -q '^DATABASE_URL=' "$ENV_FILE"; then
  echo "services/api/.env already exists — keeping existing credentials"
else
  APP_PW="$(head -c 24 /dev/urandom | base64 | tr -d '/+=' | head -c 32)"
  MIG_PW="$(head -c 24 /dev/urandom | base64 | tr -d '/+=' | head -c 32)"
  umask 077
  cat > "$ENV_FILE" <<EOF
# أسرار محلية فقط — لا تُرفع ولا تُنسخ إلى Drive
NODE_ENV=development
PORT=3000
DATABASE_URL=postgresql://yemen_market_app:${APP_PW}@127.0.0.1:${PORT}/yemen_market?schema=public
DIRECT_URL=postgresql://yemen_market_migrator:${MIG_PW}@127.0.0.1:${PORT}/yemen_market?schema=public
ALLOW_REFERENCE_SEED=false
AUTH_DEV_OTP_EXPOSE=true
EOF
  chmod 600 "$ENV_FILE"
  # حفظ كلمات المرور لخطوة إنشاء الأدوار دون طباعتها
  printf '%s\n%s\n' "$APP_PW" "$MIG_PW" > "$ROOT/.local/.db-passwords.tmp"
  chmod 600 "$ROOT/.local/.db-passwords.tmp"
  echo "Wrote local credentials to services/api/.env (600)"
fi

# أدوار/قاعدة تُنشأ إن غابت حتى لو وُجد .env من بيئة سابقة استُبدلت
# (ثنائيات وبيانات PostgreSQL خارج مساحة العمل قد تختفي؛ .env يبقى).
if [ ! -f "$ROOT/.local/.db-passwords.tmp" ] && [ -f "$ENV_FILE" ]; then
  APP_PW="$(grep '^DATABASE_URL=' "$ENV_FILE" | head -n1 | cut -d: -f3 | cut -d@ -f1)"
  MIG_PW="$(grep '^DIRECT_URL=' "$ENV_FILE" | head -n1 | cut -d: -f3 | cut -d@ -f1)"
  if [ -n "$APP_PW" ] && [ -n "$MIG_PW" ]; then
    umask 077
    printf '%s\n%s\n' "$APP_PW" "$MIG_PW" > "$ROOT/.local/.db-passwords.tmp"
    chmod 600 "$ROOT/.local/.db-passwords.tmp"
  fi
fi

if [ -f "$ROOT/.local/.db-passwords.tmp" ]; then
  APP_PW="$(grep '^DATABASE_URL=' "$ENV_FILE" | head -n1 | cut -d: -f3 | cut -d@ -f1)"
  MIG_PW="$(grep '^DIRECT_URL=' "$ENV_FILE" | head -n1 | cut -d: -f3 | cut -d@ -f1)"
  runuser -u postgres -- "$PGBIN/psql" -h "$SOCK" -p "$PORT" -d postgres \
    -v ON_ERROR_STOP=1 -q <<SQL
DO \$\$ BEGIN
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname='yemen_market_migrator') THEN
    CREATE ROLE yemen_market_migrator LOGIN CREATEDB PASSWORD '${MIG_PW}';
  END IF;
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname='yemen_market_app') THEN
    CREATE ROLE yemen_market_app LOGIN PASSWORD '${APP_PW}';
  END IF;
END \$\$;
ALTER ROLE yemen_market_migrator WITH LOGIN CREATEDB PASSWORD '${MIG_PW}';
ALTER ROLE yemen_market_app WITH LOGIN PASSWORD '${APP_PW}';
SQL
  if ! runuser -u postgres -- "$PGBIN/psql" -h "$SOCK" -p "$PORT" -d postgres -tAc \
      "SELECT 1 FROM pg_database WHERE datname='yemen_market'" | grep -q 1; then
    runuser -u postgres -- "$PGBIN/createdb" -h "$SOCK" -p "$PORT" \
      -O yemen_market_migrator yemen_market
  fi
  # CREATEDB للمرحّل لقاعدة ظل Prisma في التطوير فقط (migrate deploy إنتاجياً لا يحتاجها).
  # أقل صلاحيات للتطبيق: DML على جداول/تسلسلات الحالية والمستقبلية فقط.
  runuser -u postgres -- "$PGBIN/psql" -h "$SOCK" -p "$PORT" -d yemen_market \
    -v ON_ERROR_STOP=1 -q <<'SQL'
GRANT CONNECT ON DATABASE yemen_market TO yemen_market_app;
GRANT USAGE ON SCHEMA public TO yemen_market_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO yemen_market_app;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO yemen_market_app;
ALTER DEFAULT PRIVILEGES FOR ROLE yemen_market_migrator IN SCHEMA public
  GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO yemen_market_app;
ALTER DEFAULT PRIVILEGES FOR ROLE yemen_market_migrator IN SCHEMA public
  GRANT USAGE, SELECT ON SEQUENCES TO yemen_market_app;
SQL
  rm -f "$ROOT/.local/.db-passwords.tmp"
  echo "Roles and database ready: yemen_market (app = least privilege)"
else
  echo "Roles/database already provisioned (no password file present)"
fi
