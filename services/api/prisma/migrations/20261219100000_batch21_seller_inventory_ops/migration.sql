-- الدفعة 21: عمليات بائع ومخزون متقدمة.
-- حد تنبيه لكل متغير (null يرث حد المنتج)، أرشفة منتج قابلة
-- للاستعادة، تدقيق حركة مخزون (قبل/سبب/فاعل)، حالة تنبيه لكل
-- متغير لمنع التكرار، وسجلا استيراد CSV وعملية جماعية بمفاتيح
-- عدم تكرار. لا بيانات أو سياسات أو رسوم حقيقية جديدة مزروعة.

ALTER TABLE "products"
  ADD COLUMN "archived_at" TIMESTAMPTZ(6),
  ADD COLUMN "archived_by_user_id" TEXT;
CREATE INDEX "products_seller_id_archived_at_idx"
  ON "products" ("seller_id", "archived_at");

ALTER TABLE "product_variants"
  ADD COLUMN "low_stock_threshold" INTEGER;
ALTER TABLE "product_variants"
  ADD CONSTRAINT "product_variants_low_stock_threshold_valid"
    CHECK ("low_stock_threshold" IS NULL OR "low_stock_threshold" >= 0),
  ADD CONSTRAINT "product_variants_stock_non_negative"
    CHECK ("stock" >= 0);

ALTER TABLE "stock_movements"
  ADD COLUMN "stock_before" INTEGER,
  ADD COLUMN "reason_ar" TEXT,
  ADD COLUMN "reason_en" TEXT,
  ADD COLUMN "actor_user_id" TEXT,
  ADD COLUMN "actor_role" TEXT;
-- تعبئة قبل/بعد للحركات القائمة من دلتاها الموثقة بلا تغيير مخزون.
UPDATE "stock_movements"
  SET "stock_before" = "stock_after" - "quantity_delta"
  WHERE "stock_before" IS NULL;

CREATE TABLE "stock_alert_states" (
  "variant_id" TEXT NOT NULL,
  "product_id" TEXT NOT NULL,
  "seller_id" TEXT NOT NULL,
  "level" TEXT NOT NULL DEFAULT 'ok',
  "stock" INTEGER NOT NULL DEFAULT 0,
  "threshold" INTEGER NOT NULL DEFAULT 5,
  "last_notified_at" TIMESTAMPTZ(6),
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "stock_alert_states_pkey" PRIMARY KEY ("variant_id"),
  CONSTRAINT "stock_alert_states_level_valid"
    CHECK ("level" IN ('ok', 'low', 'out')),
  CONSTRAINT "stock_alert_states_stock_non_negative" CHECK ("stock" >= 0),
  CONSTRAINT "stock_alert_states_threshold_valid" CHECK ("threshold" >= 0),
  CONSTRAINT "stock_alert_states_variant_id_fkey"
    FOREIGN KEY ("variant_id") REFERENCES "product_variants"("id")
    ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX "stock_alert_states_seller_id_level_idx"
  ON "stock_alert_states" ("seller_id", "level");
CREATE INDEX "stock_alert_states_level_updated_at_idx"
  ON "stock_alert_states" ("level", "updated_at");

CREATE TABLE "catalog_import_jobs" (
  "id" TEXT NOT NULL,
  "seller_id" TEXT NOT NULL,
  "actor_user_id" TEXT NOT NULL,
  "idempotency_key" TEXT NOT NULL,
  "file_sha256" TEXT NOT NULL,
  "row_count" INTEGER NOT NULL,
  "created_count" INTEGER NOT NULL DEFAULT 0,
  "updated_count" INTEGER NOT NULL DEFAULT 0,
  "variant_count" INTEGER NOT NULL DEFAULT 0,
  "result" JSONB NOT NULL DEFAULT '{}',
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "catalog_import_jobs_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "catalog_import_jobs_counts_valid"
    CHECK ("row_count" >= 0 AND "created_count" >= 0
      AND "updated_count" >= 0 AND "variant_count" >= 0)
);
CREATE UNIQUE INDEX "catalog_import_jobs_seller_id_idempotency_key_key"
  ON "catalog_import_jobs" ("seller_id", "idempotency_key");
CREATE INDEX "catalog_import_jobs_seller_id_created_at_idx"
  ON "catalog_import_jobs" ("seller_id", "created_at");

CREATE TABLE "product_bulk_operations" (
  "id" TEXT NOT NULL,
  "actor_user_id" TEXT NOT NULL,
  "actor_role" TEXT NOT NULL,
  "seller_id" TEXT,
  "action" TEXT NOT NULL,
  "idempotency_key" TEXT,
  "request_hash" TEXT NOT NULL,
  "result" JSONB NOT NULL DEFAULT '{}',
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "product_bulk_operations_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "product_bulk_operations_action_valid"
    CHECK ("action" IN ('hide', 'archive', 'restore'))
);
CREATE UNIQUE INDEX "product_bulk_operations_actor_user_id_idempotency_key_key"
  ON "product_bulk_operations" ("actor_user_id", "idempotency_key");
CREATE INDEX "product_bulk_operations_seller_id_created_at_idx"
  ON "product_bulk_operations" ("seller_id", "created_at");

-- نوع حركة التعديل اليدوي المدقّق (الدفعة 21) في قيود الدفتر.
ALTER TABLE "stock_movements" DROP CONSTRAINT "stock_movements_type_valid";
ALTER TABLE "stock_movements" ADD CONSTRAINT "stock_movements_type_valid"
  CHECK ("type" IN ('reserve', 'release', 'adjust', 'return_restock', 'manual_adjust'));
ALTER TABLE "stock_movements" DROP CONSTRAINT "stock_movements_delta_sign";
ALTER TABLE "stock_movements" ADD CONSTRAINT "stock_movements_delta_sign"
  CHECK (("type" = 'reserve' AND "quantity_delta" < 0)
    OR ("type" IN ('release', 'return_restock') AND "quantity_delta" > 0)
    OR ("type" IN ('adjust', 'manual_adjust') AND "quantity_delta" <> 0));

-- إجراءات تدقيق منتج جديدة (الدفعة 21).
ALTER TABLE "product_audit_log" DROP CONSTRAINT "product_audit_log_action_valid";
ALTER TABLE "product_audit_log" ADD CONSTRAINT "product_audit_log_action_valid"
  CHECK ("action" IN ('created', 'updated', 'published', 'unpublished',
    'suspended', 'unsuspended', 'deleted', 'duplicated', 'archived',
    'restored', 'bulk_hidden', 'variant_threshold_updated'));
