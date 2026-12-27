-- الدفعة 149: نسخ قالب رد دعم بعنوان جديد
-- معطَّلاً. فهرس عناوين القوالب لنطاق
-- فحص العنوان المختلف وإعادة الإرسال.
CREATE INDEX IF NOT EXISTS
  "support_templates_title_idx"
  ON "support_templates" ("title_ar");
CREATE INDEX IF NOT EXISTS
  "support_templates_active_title_idx"
  ON "support_templates" ("is_active", "title_ar");
