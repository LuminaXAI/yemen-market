-- الدفعة 122: نشر البائع كل مسوداته
-- القابلة للنشر دفعة واحدة. فهرس جزئي
-- لنطاق العملية (منتجات بائع غير محذوفة
-- غير منشورة مرتبة بالمعرّف)؛ التدقيق
-- القائم published لكل منتج.
CREATE INDEX "products_seller_unpublished_id_idx"
    ON "products" ("seller_id", "id")
    WHERE "deleted_at" IS NULL
      AND "status" IN ('draft', 'suspended');
