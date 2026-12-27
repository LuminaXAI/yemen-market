#!/usr/bin/env bash
# الدفعة 30: استعادة نسخة infra/docker/backup.sh إلى قاعدة
# هدف معزولة أولاً (لا فوق قاعدة التشغيل أبداً بهذا السكربت).
# يتحقق من بصمات SHA-256 قبل أي استعادة، ويفشل صراحة عند
# اختلافها. التبديل إلى المستعادة قرار مشغّل موثق بعد المطابقة
# (docs/DEPLOYMENT.md)، لا خطوة تلقائية هنا.
# الاستخدام:
#   infra/docker/restore.sh <مجلد-النسخة> <اسم-قاعدة-الهدف-المعزولة>
# في وضع Compose تُستعاد داخل حاوية db؛ في الوضع المباشر عبر
# DIRECT_URL (يُبدَّل اسم القاعدة فيه إلى الهدف).
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
SRC="${1:?backup directory required}"
TARGET_DB="${2:?isolated target database name required}"
case "$TARGET_DB" in
  yemen_market|postgres|template0|template1)
    echo "refusing to restore over '$TARGET_DB' — use an isolated target" >&2
    exit 1 ;;
esac
(cd "$SRC" && sha256sum -c SHA256SUMS)

if command -v docker >/dev/null 2>&1 && docker compose version >/dev/null 2>&1; then
  echo "mode: docker compose -> $TARGET_DB"
  (cd "$ROOT" && docker compose exec -T db \
    psql -U yemen_market_migrator -d postgres -v ON_ERROR_STOP=1 \
    -c "CREATE DATABASE \"$TARGET_DB\" OWNER yemen_market_migrator")
  (cd "$ROOT" && docker compose exec -T db \
    pg_restore -U yemen_market_migrator -d "$TARGET_DB" --no-owner) \
    < "$SRC/db.dump"
  echo "storage archive kept at $SRC/storage.tar — extract into an isolated"
  echo "storage root and compare checksums before any switch (runbook)."
else
  echo "mode: direct (no docker) -> $TARGET_DB"
  : "${DIRECT_URL:?DIRECT_URL (migrator) is required in direct mode}"
  ADMIN_URL="$(printf '%s' "${DIRECT_URL%%\?*}" | sed -E 's#(/)[^/]+$#\1postgres#')"
  TARGET_URL="$(printf '%s' "${DIRECT_URL%%\?*}" | sed -E "s#(/)[^/]+\$#\\1${TARGET_DB}#")"
  psql "$ADMIN_URL" -v ON_ERROR_STOP=1 -q \
    -c "CREATE DATABASE \"$TARGET_DB\" OWNER yemen_market_migrator"
  pg_restore -d "$TARGET_URL" --no-owner "$SRC/db.dump"
  echo "storage archive kept at $SRC/storage.tar — extract isolated and compare."
fi
echo "restore done into isolated database: $TARGET_DB"
