#!/usr/bin/env bash
# نسخة احتياطية لكل التخزين الخاص: صور منتجات + إيصالات دفع + أدلة
# منازعات/إرجاعات، مع بيان بصمات SHA-256. النسخ المحلية غير مشفرة
# ولا خارج الخادم؛ للإنتاج يلزم نسخ مشفر خارجي (بند قائمة الإطلاق).
# الاستخدام: infra/storage/backup.sh [ملف-الخروج]
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
OUT="${1:-$ROOT/.local/backups/private-storage-$(date -u +%Y%m%dT%H%M%SZ).tar.gz}"
mkdir -p "$(dirname "$OUT")"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
mkdir -p "$TMP/storage"
copy_dir() {
  local name="$1" src="$2"
  mkdir -p "$TMP/storage/$name"
  if [ -d "$src" ]; then cp -a "$src/." "$TMP/storage/$name/"; fi
}
copy_dir product-images "${PRODUCT_IMAGE_STORAGE_DIR:-$ROOT/.local/product-images}"
copy_dir payment-receipts "${PAYMENT_RECEIPT_STORAGE_DIR:-$ROOT/.local/payment-receipts}"
copy_dir evidence "${EVIDENCE_STORAGE_DIR:-$ROOT/.local/evidence}"
(cd "$TMP" && find storage -type f -print0 | sort -z | xargs -0 -r sha256sum > MANIFEST.sha256)
tar -czf "$OUT" -C "$TMP" storage MANIFEST.sha256
chmod 600 "$OUT"
echo "Storage backup written: $OUT"
