#!/usr/bin/env bash
# الدفعة 30: نسخة احتياطية تشغيلية (قاعدة + تخزين) ببصمات.
# وضعان: Compose إن توفر Docker، أو مباشر عبر DATABASE_URL/
# DIRECT_URL ومجلد تخزين محلي (الوضع المختبر في بيئة الدفعة 30
# لعدم توفر Docker فيها). هذه نسخة تشغيلية سريعة للتمرين
# والرجوع؛ النسخ المشفر المجدول داخل API (الدفعة 26) يبقى
# الأساس، والنسخ خارج الخادم قرار شهاب وإنفاقه.
# الاستخدام: infra/docker/backup.sh [مجلد-إخراج]
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
OUT="${1:-$ROOT/.local/compose-backups}"
STAMP="$(date +%Y%m%d-%H%M%S)"
DEST="$OUT/backup-$STAMP"
mkdir -p "$DEST"
chmod 700 "$DEST"

if command -v docker >/dev/null 2>&1 && docker compose version >/dev/null 2>&1; then
  echo "mode: docker compose"
  (cd "$ROOT" && docker compose exec -T db \
    pg_dump -U yemen_market_migrator -d yemen_market -Fc) > "$DEST/db.dump"
  (cd "$ROOT" && docker compose exec -T api \
    tar -cf - -C /var/lib/yemen-market \
      product-images payment-receipts evidence support account-exports) \
    > "$DEST/storage.tar"
else
  echo "mode: direct (no docker) — DATABASE_URL/DIRECT_URL + local storage"
  : "${DIRECT_URL:?DIRECT_URL (migrator) is required in direct mode}"
  STORAGE_DIR="${STORAGE_ROOT:-$ROOT/.local}"
  # رابط Prisma قد يحمل ?schema=public الذي يرفضه pg_dump.
  pg_dump "${DIRECT_URL%%\?*}" -Fc -f "$DEST/db.dump"
  tar -cf "$DEST/storage.tar" -C "$STORAGE_DIR" \
    product-images payment-receipts evidence support 2>/dev/null || \
    tar -cf "$DEST/storage.tar" --files-from /dev/null
fi

(cd "$DEST" && sha256sum db.dump storage.tar > SHA256SUMS)
chmod 600 "$DEST"/*
echo "backup written: $DEST"
cat "$DEST/SHA256SUMS"
