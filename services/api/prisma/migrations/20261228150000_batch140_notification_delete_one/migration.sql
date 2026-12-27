-- الدفعة 140: حذف صاحب الحساب إشعاره
-- الظاهر الواحد نهائياً. فهرس نطاق العملية.
CREATE INDEX IF NOT EXISTS
  "notifications_user_delivery_archived_idx"
  ON "notifications" ("user_id", "delivery_state", "archived_at");
