-- الدفعة 112: تعليم كل إشعارات صاحب الحساب
-- الظاهرة غير المؤرشفة غير مقروءة (بفئة
-- اختيارية) بتدقيق بعدّاد المتأثر وعدم تكرار
-- عند الفراغ. فهرس جزئي لنطاق العملية وحده:
-- ظاهر مقروء غير مؤرشف لصاحب حساب بفئة.
CREATE INDEX IF NOT EXISTS
  "notifications_read_visible_user_category_idx"
  ON "notifications" ("user_id", "category")
  WHERE "read_at" IS NOT NULL
    AND "archived_at" IS NULL
    AND "delivery_state" = 'delivered';
