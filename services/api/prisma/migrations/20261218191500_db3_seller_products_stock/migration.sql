-- DB-3: كتابة منتجات البائع وإشراف الإدارة والمخزون في PostgreSQL.
-- إغلاق حد DB-1: لا كتابة ذاكرية للكتالوج بعد هذه الترحيلة عند سائق Prisma.

-- تزامن متفائل على المنتج + حذف منطقي للمتغيرات (يحرّر SKU وتبقى الحركات)
ALTER TABLE "products" ADD COLUMN "version" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "product_variants" ADD COLUMN "deleted_at" TIMESTAMPTZ(6);

-- عقد API يسمح باسم إنجليزي فارغ للمنتج/المتغير (العربي إلزامي)؛
-- قيد DB-1 كان أشد من العقد، فيُخفَّف لاسم عربي وSKU غير فارغين.
ALTER TABLE "products" DROP CONSTRAINT "products_names_nonempty";
ALTER TABLE "products"
  ADD CONSTRAINT "products_names_nonempty"
    CHECK (length(btrim("name_ar")) > 0 AND length(btrim("sku")) > 0),
  ADD CONSTRAINT "products_version_nonnegative" CHECK ("version" >= 0);
ALTER TABLE "product_variants" DROP CONSTRAINT "product_variants_names_nonempty";
ALTER TABLE "product_variants"
  ADD CONSTRAINT "product_variants_names_nonempty"
    CHECK (length(btrim("name_ar")) > 0 AND length(btrim("sku")) > 0);

-- SKU فريد داخل البائع بلا حساسية لحالة الأحرف كما في API،
-- للمنتجات والمتغيرات غير المحذوفة منطقياً فقط.
DROP INDEX "products_seller_sku_active_unique";
CREATE UNIQUE INDEX "products_seller_sku_active_unique"
  ON "products" ("seller_id", lower("sku"))
  WHERE "deleted_at" IS NULL;
CREATE UNIQUE INDEX "product_variants_seller_sku_active_unique"
  ON "product_variants" ("seller_id", lower("sku"))
  WHERE "deleted_at" IS NULL;

-- سجل تدقيق إدارة المنتجات
CREATE TABLE "product_audit_log" (
    "id" TEXT NOT NULL,
    "seq" SERIAL NOT NULL,
    "product_id" TEXT NOT NULL,
    "seller_id" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "actor_user_id" TEXT NOT NULL,
    "actor_role" TEXT NOT NULL,
    "reason_ar" TEXT,
    "reason_en" TEXT,
    "at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "product_audit_log_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "product_audit_log_seq_key" ON "product_audit_log"("seq");
CREATE INDEX "product_audit_log_product_id_at_idx" ON "product_audit_log"("product_id", "at");
CREATE INDEX "product_audit_log_seller_id_at_idx" ON "product_audit_log"("seller_id", "at");
CREATE INDEX "product_audit_log_action_at_idx" ON "product_audit_log"("action", "at");

ALTER TABLE "product_audit_log" ADD CONSTRAINT "product_audit_log_product_id_fkey"
  FOREIGN KEY ("product_id") REFERENCES "products"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "product_audit_log" ADD CONSTRAINT "product_audit_log_seller_id_fkey"
  FOREIGN KEY ("seller_id") REFERENCES "sellers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "product_audit_log"
  ADD CONSTRAINT "product_audit_log_action_valid"
    CHECK ("action" IN ('created', 'updated', 'published', 'unpublished', 'suspended', 'unsuspended', 'deleted')),
  ADD CONSTRAINT "product_audit_log_actor_role_valid"
    CHECK ("actor_role" IN ('customer', 'seller', 'admin', 'driver'));

-- دفتر حركات المخزون: مرجع عملية فريد لكل نوع/متغير فلا حجز أو تحرير مكرر
CREATE TABLE "stock_movements" (
    "id" TEXT NOT NULL,
    "seq" SERIAL NOT NULL,
    "product_id" TEXT NOT NULL,
    "variant_id" TEXT NOT NULL,
    "seller_id" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "quantity_delta" INTEGER NOT NULL,
    "stock_after" INTEGER NOT NULL,
    "reference_type" TEXT NOT NULL,
    "reference_id" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "stock_movements_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "stock_movements_seq_key" ON "stock_movements"("seq");
CREATE UNIQUE INDEX "stock_movements_type_reference_type_reference_id_variant_id_key"
  ON "stock_movements"("type", "reference_type", "reference_id", "variant_id");
CREATE INDEX "stock_movements_variant_id_created_at_idx" ON "stock_movements"("variant_id", "created_at");
CREATE INDEX "stock_movements_product_id_created_at_idx" ON "stock_movements"("product_id", "created_at");
CREATE INDEX "stock_movements_reference_type_reference_id_idx" ON "stock_movements"("reference_type", "reference_id");

ALTER TABLE "stock_movements" ADD CONSTRAINT "stock_movements_product_id_fkey"
  FOREIGN KEY ("product_id") REFERENCES "products"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "stock_movements" ADD CONSTRAINT "stock_movements_variant_id_fkey"
  FOREIGN KEY ("variant_id") REFERENCES "product_variants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "stock_movements" ADD CONSTRAINT "stock_movements_seller_id_fkey"
  FOREIGN KEY ("seller_id") REFERENCES "sellers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "stock_movements"
  ADD CONSTRAINT "stock_movements_type_valid"
    CHECK ("type" IN ('reserve', 'release', 'adjust')),
  ADD CONSTRAINT "stock_movements_delta_sign"
    CHECK (("type" = 'reserve' AND "quantity_delta" < 0)
        OR ("type" = 'release' AND "quantity_delta" > 0)
        OR ("type" = 'adjust' AND "quantity_delta" <> 0)),
  ADD CONSTRAINT "stock_movements_stock_after_nonnegative"
    CHECK ("stock_after" >= 0),
  ADD CONSTRAINT "stock_movements_reference_nonempty"
    CHECK (length(btrim("reference_type")) > 0 AND length(btrim("reference_id")) > 0);
