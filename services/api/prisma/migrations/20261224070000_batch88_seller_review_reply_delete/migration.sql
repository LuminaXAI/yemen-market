-- الدفعة 88: حذف بائع المنتج لرده على مراجعة موثقة.
-- النص المحذوف لا يعود لأي عرض؛ يبقى في سجل تدقيق ما بعد
-- البيع وحده مع عدّاد حذف ووقت آخر حذف للبائع/الإدارة.
ALTER TABLE "product_reviews"
  ADD COLUMN "seller_reply_deleted_count" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "seller_reply_last_deleted_at" TIMESTAMPTZ(6),
  ADD CONSTRAINT "product_reviews_seller_reply_deleted_check"
    CHECK ("seller_reply_deleted_count" >= 0);
