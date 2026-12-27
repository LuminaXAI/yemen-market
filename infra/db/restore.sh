#!/usr/bin/env bash
# استعادة نسخة pg_dump إلى قاعدة هدف منفصلة (تمرين استعادة/إنقاذ).
# الاستخدام: RESTORE_DATABASE_URL=postgresql://.../yemen_market_restore \
#   infra/db/restore.sh path/to/backup.dump
# حماية: يرفض الاستعادة إلى قاعدة اسمها لا يحتوي restore/test ما لم
# يُضبط صراحة ALLOW_RESTORE_OVERWRITE=true — لا حذف بيانات إنتاج بالخطأ.
set -euo pipefail

: "${RESTORE_DATABASE_URL:?RESTORE_DATABASE_URL is required}"
BACKUP_FILE="${1:?backup file path is required}"
test -f "$BACKUP_FILE"

DB_NAME="$(printf '%s' "$RESTORE_DATABASE_URL" | sed -E 's#.*/([^/?]+)(\?.*)?$#\1#')"
case "$DB_NAME" in
  *restore*|*test*) ;;
  *)
    if [ "${ALLOW_RESTORE_OVERWRITE:-}" != "true" ]; then
      echo "Refusing to restore into '$DB_NAME': use a *restore*/*test* database or set ALLOW_RESTORE_OVERWRITE=true" >&2
      exit 1
    fi
    ;;
esac

PGBIN="${PGBIN:-/usr/lib/postgresql/16/bin}"
CLEAN_URL="$(printf '%s' "$RESTORE_DATABASE_URL" | sed -E 's/[?&]schema=[^&]*//; s/\?$//')"
"$PGBIN/pg_restore" --clean --if-exists --no-owner --no-privileges \
  --dbname="$CLEAN_URL" "$BACKUP_FILE"
echo "Restored $BACKUP_FILE into database '$DB_NAME'"
