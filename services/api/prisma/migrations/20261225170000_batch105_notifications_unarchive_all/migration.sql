-- الدفعة 105: إلغاء أرشفة كل إشعارات صاحب الحساب
-- المؤرشفة الظاهرة (بفئة اختيارية) بتدقيق بعدّاد
-- المتأثر وعدم تكرار عند الفراغ. فهرس جزئي لنطاق
-- العملية وحده: ظاهر مؤرشف لصاحب حساب بفئة.
CREATE INDEX IF NOT EXISTS
  "notifications_archived_visible_user_category_idx"
  ON "notifications" ("user_id", "category")
  WHERE "archived_at" IS NOT NULL
    AND "delivery_state" = 'delivered';
