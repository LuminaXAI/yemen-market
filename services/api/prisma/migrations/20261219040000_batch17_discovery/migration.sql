-- الدفعة 17: اكتشاف المتجر — رابط منتج نظيف، مفضلة ومقارنة عميل،
-- وفهارس بحث وفلاتر. لا بيانات حقيقية مفترضة؛ التجريبي يبقى موسوماً.

-- رابط منتج نظيف فريد + تعبئة من المعرّف القائم (prod-x -> x).
ALTER TABLE "products" ADD COLUMN "slug" TEXT;
UPDATE "products"
SET "slug" = regexp_replace("id", '^prod-', '')
WHERE "slug" IS NULL;
CREATE UNIQUE INDEX "products_slug_key" ON "products"("slug");

-- مفضلة عميل بعزل حساب ولقطة عرض آمنة.
CREATE TABLE "customer_favorites" (
    "customer_id" TEXT NOT NULL,
    "product_id" TEXT NOT NULL,
    "seq" SERIAL NOT NULL,
    "name_snapshot_ar" TEXT NOT NULL,
    "price_snapshot_yer" INTEGER,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "customer_favorites_pkey" PRIMARY KEY ("customer_id", "product_id"),
    CONSTRAINT "customer_favorites_price_snapshot_check" CHECK ("price_snapshot_yer" IS NULL OR "price_snapshot_yer" >= 0)
);
CREATE UNIQUE INDEX "customer_favorites_seq_key" ON "customer_favorites"("seq");
CREATE INDEX "customer_favorites_customer_seq_idx" ON "customer_favorites"("customer_id", "seq" DESC);
CREATE INDEX "customer_favorites_product_idx" ON "customer_favorites"("product_id");
ALTER TABLE "customer_favorites" ADD CONSTRAINT "customer_favorites_customer_id_fkey"
    FOREIGN KEY ("customer_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "customer_favorites" ADD CONSTRAINT "customer_favorites_product_id_fkey"
    FOREIGN KEY ("product_id") REFERENCES "products"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- مقارنة منتجات محفوظة (حد 4 خادمياً).
CREATE TABLE "customer_comparison_items" (
    "customer_id" TEXT NOT NULL,
    "product_id" TEXT NOT NULL,
    "seq" SERIAL NOT NULL,
    "name_snapshot_ar" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "customer_comparison_items_pkey" PRIMARY KEY ("customer_id", "product_id")
);
CREATE UNIQUE INDEX "customer_comparison_items_seq_key" ON "customer_comparison_items"("seq");
CREATE INDEX "customer_comparison_items_customer_seq_idx" ON "customer_comparison_items"("customer_id", "seq");
CREATE INDEX "customer_comparison_items_product_idx" ON "customer_comparison_items"("product_id");
ALTER TABLE "customer_comparison_items" ADD CONSTRAINT "customer_comparison_items_customer_id_fkey"
    FOREIGN KEY ("customer_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "customer_comparison_items" ADD CONSTRAINT "customer_comparison_items_product_id_fkey"
    FOREIGN KEY ("product_id") REFERENCES "products"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- فهارس اكتشاف: منشور فقط، فلاتر تصنيف/بائع/محافظة/مديرية،
-- متغيرات قابلة للشراء، ومتوسط تقييم المراجعات المنشورة.
CREATE INDEX "products_published_discovery_idx"
    ON "products"("category_id", "seller_id", "created_at" DESC)
    WHERE "status" = 'published' AND "deleted_at" IS NULL;
CREATE INDEX "sellers_active_region_idx"
    ON "sellers"("governorate_code", "district_code")
    WHERE "status" = 'active';
CREATE INDEX "product_variants_purchasable_idx"
    ON "product_variants"("product_id", "price_delta_yer")
    WHERE "deleted_at" IS NULL AND "is_active" = true;
CREATE INDEX "product_variants_instock_idx"
    ON "product_variants"("product_id")
    WHERE "deleted_at" IS NULL AND "is_active" = true AND "stock" > 0;
CREATE INDEX "product_reviews_published_rating_idx"
    ON "product_reviews"("product_id", "rating")
    WHERE "status" = 'published';
CREATE INDEX "product_reviews_seller_published_idx"
    ON "product_reviews"("seller_id", "rating")
    WHERE "status" = 'published';

-- بحث نصي مطبّع بثلاثيات: LIKE '%..%' على الاسم والوصف والوسوم والمتغير.
CREATE EXTENSION IF NOT EXISTS pg_trgm;
CREATE INDEX "products_name_ar_trgm_idx"
    ON "products" USING GIN (normalize_search_text("name_ar") gin_trgm_ops)
    WHERE "status" = 'published' AND "deleted_at" IS NULL;
CREATE INDEX "products_name_en_trgm_idx"
    ON "products" USING GIN (normalize_search_text("name_en") gin_trgm_ops)
    WHERE "status" = 'published' AND "deleted_at" IS NULL;
CREATE INDEX "products_desc_ar_trgm_idx"
    ON "products" USING GIN (normalize_search_text("description_ar") gin_trgm_ops)
    WHERE "status" = 'published' AND "deleted_at" IS NULL;
CREATE INDEX "product_tags_tag_trgm_idx"
    ON "product_tags" USING GIN (normalize_search_text("tag") gin_trgm_ops);
CREATE INDEX "product_variants_name_ar_trgm_idx"
    ON "product_variants" USING GIN (normalize_search_text("name_ar") gin_trgm_ops)
    WHERE "deleted_at" IS NULL;
CREATE INDEX "sellers_name_ar_trgm_idx"
    ON "sellers" USING GIN (normalize_search_text("name_ar") gin_trgm_ops)
    WHERE "status" = 'active';
