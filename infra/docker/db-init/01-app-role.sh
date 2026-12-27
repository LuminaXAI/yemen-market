#!/bin/sh
# الدفعة 30: دور تطبيق بأقل صلاحيات داخل حاوية PostgreSQL المحلية.
# يعمل مرة واحدة عند تهيئة مجلد بيانات فارغ (docker-entrypoint).
# المرحّل (POSTGRES_USER) مالك القاعدة؛ التطبيق DML فقط على
# الجداول/التسلسلات الحالية والمستقبلية، بلا DDL ولا حذف قاعدة.
# كلمة مرور التطبيق من البيئة فقط ولا تُطبع.
set -eu
: "${POSTGRES_APP_PASSWORD:?POSTGRES_APP_PASSWORD is required}"
psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname "$POSTGRES_DB" \
  -v app_password="$POSTGRES_APP_PASSWORD" <<'SQL'
SELECT format('CREATE ROLE yemen_market_app LOGIN PASSWORD %L', :'app_password')
WHERE NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'yemen_market_app')
\gexec
GRANT CONNECT ON DATABASE yemen_market TO yemen_market_app;
GRANT USAGE ON SCHEMA public TO yemen_market_app;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO yemen_market_app;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO yemen_market_app;
ALTER DEFAULT PRIVILEGES FOR ROLE yemen_market_migrator IN SCHEMA public
  GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO yemen_market_app;
ALTER DEFAULT PRIVILEGES FOR ROLE yemen_market_migrator IN SCHEMA public
  GRANT USAGE, SELECT ON SEQUENCES TO yemen_market_app;
SQL
echo "yemen_market_app role ready (least privilege DML only)"
