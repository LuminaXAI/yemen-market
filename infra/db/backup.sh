#!/usr/bin/env bash
# نسخة احتياطية منطقية لقاعدة Yemen Market بصيغة pg_dump المخصصة.
# الاستخدام: DATABASE_URL=postgresql://... infra/db/backup.sh [مجلد-الإخراج]
# لا تُكتب كلمة المرور في السجل؛ الرابط يأتي من البيئة فقط.
set -euo pipefail

: "${DATABASE_URL:?DATABASE_URL is required}"
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
PGBIN="${PGBIN:-/usr/lib/postgresql/16/bin}"
OUT_DIR="${1:-$ROOT/.local/backups}"
mkdir -p "$OUT_DIR"
STAMP="$(date -u +%Y%m%dT%H%M%SZ)"
OUT_FILE="$OUT_DIR/yemen-market-$STAMP.dump"

# إزالة معامل schema الخاص بـ Prisma الذي لا يقبله pg_dump
CLEAN_URL="$(printf '%s' "$DATABASE_URL" | sed -E 's/[?&]schema=[^&]*//; s/\?$//')"
"$PGBIN/pg_dump" --format=custom --no-owner --no-privileges \
  --file="$OUT_FILE" "$CLEAN_URL"
chmod 600 "$OUT_FILE"
echo "Backup written: $OUT_FILE"
