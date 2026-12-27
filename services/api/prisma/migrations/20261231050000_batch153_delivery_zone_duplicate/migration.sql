-- الدفعة 153: نسخ منطقة توصيل معطَّلة بلا
-- مديريات. فهارس كود/محافظة وحالة المنطقة.
CREATE INDEX IF NOT EXISTS
  "delivery_zones_code_active_idx"
  ON "delivery_zones" ("code", "is_active");
CREATE INDEX IF NOT EXISTS
  "delivery_zones_governorate_active_code_idx"
  ON "delivery_zones" ("governorate_code", "is_active", "code");
