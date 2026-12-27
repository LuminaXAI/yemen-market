-- الدفعة 151: نسخ قالب إشعار بمفتاح جديد
-- معطَّلاً. فهارس مفتاح وفئة القوالب لنطاق
-- فحص المفتاح المختلف وإعادة الإرسال.
CREATE INDEX IF NOT EXISTS
  "notification_templates_key_active_idx"
  ON "notification_templates" ("key", "is_active");
CREATE INDEX IF NOT EXISTS
  "notification_templates_category_active_idx"
  ON "notification_templates" ("category", "is_active");
