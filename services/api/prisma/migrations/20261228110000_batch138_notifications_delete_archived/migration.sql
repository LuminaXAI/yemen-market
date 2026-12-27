-- الدفعة 138: حذف صاحب الحساب إشعاراته
-- المؤرشفة الظاهرة نهائياً بفئة اختيارية.
-- فهرس نطاق العملية وحده.
CREATE INDEX IF NOT EXISTS
  "notifications_user_archived_category_idx"
  ON "notifications" ("user_id", "archived_at", "category");
