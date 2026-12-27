-- الدفعة 125: إخفاء البائع كل منتجاته
-- المنشورة دفعة واحدة. فهرس جزئي لنطاق
-- العملية (منتجات بائع منشورة غير محذوفة
-- مرتبة بالمعرّف)؛ التدقيق القائم
-- unpublished لكل منتج.
CREATE INDEX "products_seller_published_id_idx"
    ON "products" ("seller_id", "id")
    WHERE "deleted_at" IS NULL
      AND "status" = 'published';
