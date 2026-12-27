#!/usr/bin/env bash
# استعادة التخزين الخاص مع التحقق من بصمات البيان قبل الكتابة.
# الأرشيف الجديد (storage/) يُستعاد تحت مجلد الهدف بأسمائه الثلاثة،
# والأرشيف القديم (product-images/ فقط) يُستعاد كما كان.
# الاستخدام: infra/storage/restore.sh <archive.tar.gz> <مجلد-الهدف>
# يرفض الكتابة فوق مجلد غير فارغ ما لم يُضبط ALLOW_STORAGE_RESTORE_OVERWRITE=true.
set -euo pipefail
ARCHIVE="${1:?archive path required}"
TARGET="${2:?target directory required}"
if [ -d "$TARGET" ] && [ -n "$(ls -A "$TARGET" 2>/dev/null)" ] && [ "${ALLOW_STORAGE_RESTORE_OVERWRITE:-false}" != "true" ]; then
  echo "Refusing to restore over non-empty directory: $TARGET" >&2
  exit 1
fi
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
tar -xzf "$ARCHIVE" -C "$TMP"
(cd "$TMP" && sha256sum -c MANIFEST.sha256 --quiet)
mkdir -p "$TARGET"
if [ -d "$TMP/storage" ]; then
  cp -a "$TMP/storage/." "$TARGET/"
else
  cp -a "$TMP/product-images/." "$TARGET/"
fi
echo "Storage restored to: $TARGET (manifest hashes verified)"
