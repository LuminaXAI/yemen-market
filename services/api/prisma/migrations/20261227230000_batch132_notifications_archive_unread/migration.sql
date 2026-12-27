-- الدفعة 132: أرشفة كل إشعارات صاحب الحساب
-- الظاهرة غير المقروءة (بفئة اختيارية) بتدقيق
-- بعدّاد المتأثر وعدم تكرار عند الفراغ. فهرس
-- جزئي لنطاق العملية وحده: ظاهر غير مقروء غير
-- مؤرشف لصاحب حساب بفئة.
CREATE INDEX IF NOT EXISTS
  "notifications_unread_visible_user_category_idx"
  ON "notifications" ("user_id", "category")
  WHERE "read_at" IS NULL
    AND "archived_at" IS NULL
    AND "delivery_state" = 'delivered';
