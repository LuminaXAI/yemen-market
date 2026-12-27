-- الدفعة 106: أرشفة كل إشعارات صاحب الحساب
-- الظاهرة غير المؤرشفة (بفئة اختيارية) بتدقيق
-- بعدّاد المتأثر وعدم تكرار عند الفراغ. فهرس
-- جزئي لنطاق العملية وحده: ظاهر غير مؤرشف
-- لصاحب حساب بفئة.
CREATE INDEX IF NOT EXISTS
  "notifications_unarchived_visible_user_category_idx"
  ON "notifications" ("user_id", "category")
  WHERE "archived_at" IS NULL
    AND "delivery_state" = 'delivered';
