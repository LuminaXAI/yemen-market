-- الدفعة 129: استعادة البائع كل منتجاته المؤرشفة
-- دفعة واحدة. فهرس جزئي لنطاق العملية (منتجات
-- بائع مؤرشفة غير محذوفة مرتبة بالمعرّف)؛
-- التدقيق القائم restored لكل منتج.
CREATE INDEX "products_seller_archived_id_idx"
    ON "products" ("seller_id", "id")
    WHERE "deleted_at" IS NULL
      AND "archived_at" IS NOT NULL;
