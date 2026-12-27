-- الدفعة 152: نسخ تصنيف مسودة برابط واسمين
-- جدد. فهارس حالة/رابط وتدقيق النسخ.
CREATE INDEX IF NOT EXISTS
  "categories_status_slug_idx"
  ON "categories" ("status", "slug");
CREATE INDEX IF NOT EXISTS
  "catalog_taxonomy_audit_entity_action_idx"
  ON "catalog_taxonomy_audit_log" ("entity_type", "action");
