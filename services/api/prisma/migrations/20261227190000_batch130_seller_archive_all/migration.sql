-- الدفعة 130: أرشفة البائع كل منتجاته غير المؤرشفة
-- دفعة واحدة. فهرس جزئي لنطاق العملية (منتجات
-- بائع غير مؤرشفة غير محذوفة مرتبة بالمعرّف)؛
-- التدقيق القائم archived لكل منتج.
CREATE INDEX "products_seller_unarchived_id_idx"
    ON "products" ("seller_id", "id")
    WHERE "deleted_at" IS NULL
      AND "archived_at" IS NULL;
