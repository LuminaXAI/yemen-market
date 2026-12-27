-- CreateTable
CREATE TABLE "categories" (
    "id" TEXT NOT NULL,
    "slug" TEXT NOT NULL,
    "name_ar" TEXT NOT NULL,
    "name_en" TEXT NOT NULL,
    "is_demo" BOOLEAN NOT NULL DEFAULT false,
    "sort_order" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "categories_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "sellers" (
    "id" TEXT NOT NULL,
    "name_ar" TEXT NOT NULL,
    "name_en" TEXT NOT NULL,
    "governorate_code" TEXT NOT NULL,
    "city_ar" TEXT NOT NULL,
    "city_en" TEXT NOT NULL,
    "is_demo" BOOLEAN NOT NULL DEFAULT false,
    "sort_order" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "sellers_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "products" (
    "id" TEXT NOT NULL,
    "sku" TEXT NOT NULL,
    "category_id" TEXT NOT NULL,
    "seller_id" TEXT NOT NULL,
    "name_ar" TEXT NOT NULL,
    "name_en" TEXT NOT NULL,
    "description_ar" TEXT NOT NULL,
    "description_en" TEXT NOT NULL,
    "price_yer" INTEGER NOT NULL,
    "currency" CHAR(3) NOT NULL DEFAULT 'YER',
    "status" TEXT NOT NULL DEFAULT 'draft',
    "suspended_by" TEXT,
    "suspension_reason_ar" TEXT,
    "suspension_reason_en" TEXT,
    "low_stock_threshold" INTEGER NOT NULL DEFAULT 5,
    "is_demo" BOOLEAN NOT NULL DEFAULT false,
    "sort_order" INTEGER NOT NULL DEFAULT 0,
    "deleted_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "products_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "product_variants" (
    "id" TEXT NOT NULL,
    "product_id" TEXT NOT NULL,
    "seller_id" TEXT NOT NULL,
    "sku" TEXT NOT NULL,
    "name_ar" TEXT NOT NULL,
    "name_en" TEXT NOT NULL,
    "price_delta_yer" INTEGER NOT NULL DEFAULT 0,
    "stock" INTEGER NOT NULL DEFAULT 0,
    "attributes" JSONB NOT NULL DEFAULT '{}',
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "sort_order" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "product_variants_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "product_images" (
    "id" TEXT NOT NULL,
    "product_id" TEXT NOT NULL,
    "url" TEXT,
    "storage_key" TEXT,
    "alt_ar" TEXT,
    "is_demo" BOOLEAN NOT NULL DEFAULT false,
    "sort_order" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "product_images_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "product_tags" (
    "productId" TEXT NOT NULL,
    "tag" TEXT NOT NULL,
    "sort_order" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "product_tags_pkey" PRIMARY KEY ("productId","tag")
);

-- CreateIndex
CREATE UNIQUE INDEX "categories_slug_key" ON "categories"("slug");

-- CreateIndex
CREATE INDEX "categories_sort_order_id_idx" ON "categories"("sort_order", "id");

-- CreateIndex
CREATE INDEX "sellers_governorate_code_idx" ON "sellers"("governorate_code");

-- CreateIndex
CREATE INDEX "sellers_sort_order_id_idx" ON "sellers"("sort_order", "id");

-- CreateIndex
CREATE INDEX "products_status_category_id_idx" ON "products"("status", "category_id");

-- CreateIndex
CREATE INDEX "products_seller_id_status_idx" ON "products"("seller_id", "status");

-- CreateIndex
CREATE INDEX "products_seller_id_sku_idx" ON "products"("seller_id", "sku");

-- CreateIndex
CREATE INDEX "products_name_ar_idx" ON "products"("name_ar");

-- CreateIndex
CREATE INDEX "products_name_en_idx" ON "products"("name_en");

-- CreateIndex
CREATE INDEX "products_sort_order_id_idx" ON "products"("sort_order", "id");

-- CreateIndex
CREATE INDEX "product_variants_seller_id_sku_idx" ON "product_variants"("seller_id", "sku");

-- CreateIndex
CREATE INDEX "product_variants_product_id_sort_order_idx" ON "product_variants"("product_id", "sort_order");

-- CreateIndex
CREATE INDEX "product_variants_product_id_stock_idx" ON "product_variants"("product_id", "stock");

-- CreateIndex
CREATE UNIQUE INDEX "product_variants_product_id_sku_key" ON "product_variants"("product_id", "sku");

-- CreateIndex
CREATE INDEX "product_images_product_id_idx" ON "product_images"("product_id");

-- CreateIndex
CREATE UNIQUE INDEX "product_images_product_id_sort_order_key" ON "product_images"("product_id", "sort_order");

-- CreateIndex
CREATE INDEX "product_tags_tag_idx" ON "product_tags"("tag");

-- AddForeignKey
ALTER TABLE "sellers" ADD CONSTRAINT "sellers_governorate_code_fkey" FOREIGN KEY ("governorate_code") REFERENCES "governorates"("code") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "products" ADD CONSTRAINT "products_category_id_fkey" FOREIGN KEY ("category_id") REFERENCES "categories"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "products" ADD CONSTRAINT "products_seller_id_fkey" FOREIGN KEY ("seller_id") REFERENCES "sellers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "product_variants" ADD CONSTRAINT "product_variants_product_id_fkey" FOREIGN KEY ("product_id") REFERENCES "products"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "product_variants" ADD CONSTRAINT "product_variants_seller_id_fkey" FOREIGN KEY ("seller_id") REFERENCES "sellers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "product_images" ADD CONSTRAINT "product_images_product_id_fkey" FOREIGN KEY ("product_id") REFERENCES "products"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "product_tags" ADD CONSTRAINT "product_tags_productId_fkey" FOREIGN KEY ("productId") REFERENCES "products"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- DB-1: قيود سلامة الكتالوج (Prisma لا يعبّر عن CHECK/الفهارس الجزئية)
ALTER TABLE "categories"
  ADD CONSTRAINT "categories_names_nonempty"
    CHECK (length(btrim("name_ar")) > 0 AND length(btrim("name_en")) > 0),
  ADD CONSTRAINT "categories_sort_order_nonnegative" CHECK ("sort_order" >= 0);

ALTER TABLE "sellers"
  ADD CONSTRAINT "sellers_names_nonempty"
    CHECK (length(btrim("name_ar")) > 0 AND length(btrim("name_en")) > 0
       AND length(btrim("city_ar")) > 0 AND length(btrim("city_en")) > 0),
  ADD CONSTRAINT "sellers_sort_order_nonnegative" CHECK ("sort_order" >= 0);

ALTER TABLE "products"
  ADD CONSTRAINT "products_names_nonempty"
    CHECK (length(btrim("name_ar")) > 0 AND length(btrim("name_en")) > 0
       AND length(btrim("sku")) > 0),
  ADD CONSTRAINT "products_price_positive" CHECK ("price_yer" > 0),
  ADD CONSTRAINT "products_currency_yer" CHECK ("currency" = 'YER'),
  ADD CONSTRAINT "products_status_valid"
    CHECK ("status" IN ('draft', 'published', 'suspended')),
  ADD CONSTRAINT "products_suspended_by_valid"
    CHECK ("suspended_by" IS NULL OR "suspended_by" IN ('seller', 'admin')),
  ADD CONSTRAINT "products_low_stock_nonnegative"
    CHECK ("low_stock_threshold" >= 0),
  ADD CONSTRAINT "products_sort_order_nonnegative" CHECK ("sort_order" >= 0);

-- SKU المنتج فريد داخل بائعه ما لم يُحذف منطقياً (يحرّر الحذف الـSKU كما في API)
CREATE UNIQUE INDEX "products_seller_sku_active_unique"
  ON "products" ("seller_id", "sku")
  WHERE "deleted_at" IS NULL;

ALTER TABLE "product_variants"
  ADD CONSTRAINT "product_variants_names_nonempty"
    CHECK (length(btrim("name_ar")) > 0 AND length(btrim("name_en")) > 0
       AND length(btrim("sku")) > 0),
  ADD CONSTRAINT "product_variants_stock_nonnegative" CHECK ("stock" >= 0),
  ADD CONSTRAINT "product_variants_sort_order_nonnegative"
    CHECK ("sort_order" >= 0);

ALTER TABLE "product_images"
  ADD CONSTRAINT "product_images_source_present"
    CHECK ("url" IS NOT NULL OR "storage_key" IS NOT NULL),
  ADD CONSTRAINT "product_images_sort_order_nonnegative"
    CHECK ("sort_order" >= 0);

ALTER TABLE "product_tags"
  ADD CONSTRAINT "product_tags_tag_nonempty" CHECK (length(btrim("tag")) > 0),
  ADD CONSTRAINT "product_tags_sort_order_nonnegative"
    CHECK ("sort_order" >= 0);

-- تطبيع بحث مطابق ل normalizeText في catalog.service:
-- حروف صغيرة، إزالة تشكيل/تطويل، توحيد أإآ→ا ة→ه ى→ي ؤ→و ئ→ي.
CREATE OR REPLACE FUNCTION normalize_search_text(value text)
RETURNS text
LANGUAGE sql
IMMUTABLE
AS $$
  SELECT translate(
    regexp_replace(lower(coalesce(value, '')), '[ً-ٰٟـ]', '', 'g'),
    'أإآةىؤئ',
    'اااهيوي'
  )
$$;
