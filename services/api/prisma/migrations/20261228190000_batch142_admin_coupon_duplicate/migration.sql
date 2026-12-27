-- الدفعة 142: نسخ الإدارة كوبون منصتها برمز جديد
-- معطَّلاً. فهرس نطاق كوبونات المنصة للنسخ والتدقيق.
CREATE INDEX IF NOT EXISTS
  "coupons_owner_type_code_idx"
  ON "coupons" ("owner_type", "code");
