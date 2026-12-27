-- الدفعة 25: بيانات مناطق ومديريات وأحياء مرجعية.
-- لا قائمة جغرافية جديدة مخترعة: القائم (22 محافظة و26 مديرية
-- عيّنة موسومة) يبقى كما هو بمصدر عيّنة صريح، والأحياء تبدأ فارغة.
ALTER TABLE "governorates" ADD COLUMN "is_active" BOOLEAN NOT NULL DEFAULT true;
ALTER TABLE "governorates" ADD COLUMN "source_name" TEXT;
ALTER TABLE "governorates" ADD COLUMN "source_ref" TEXT;
ALTER TABLE "governorates" ADD COLUMN "version" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "governorates" ADD CONSTRAINT "governorates_version_check" CHECK ("version" >= 0);
UPDATE "governorates" SET "source_name" = 'seed-reference-22'
  WHERE "source_name" IS NULL;

ALTER TABLE "districts" ADD COLUMN "is_active" BOOLEAN NOT NULL DEFAULT true;
ALTER TABLE "districts" ADD COLUMN "source_name" TEXT;
ALTER TABLE "districts" ADD COLUMN "source_ref" TEXT;
ALTER TABLE "districts" ADD COLUMN "merged_into_governorate_code" TEXT;
ALTER TABLE "districts" ADD COLUMN "merged_into_district_code" TEXT;
ALTER TABLE "districts" ADD COLUMN "version" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "districts" ADD CONSTRAINT "districts_version_check" CHECK ("version" >= 0);
ALTER TABLE "districts" ADD CONSTRAINT "districts_merge_pair_check"
  CHECK (("merged_into_governorate_code" IS NULL) = ("merged_into_district_code" IS NULL));
ALTER TABLE "districts" ADD CONSTRAINT "districts_merged_inactive_check"
  CHECK ("merged_into_district_code" IS NULL OR NOT "is_active");
-- العيّنة القائمة تُوسم مصدرها صراحة؛ غير العيّنة بلا مصدر يبقى
-- فارغاً ليظهر في تدقيق الإدارة ولا يُدّعى رسمياً.
UPDATE "districts" SET "source_name" = 'sample-seed'
  WHERE "is_sample" AND "source_name" IS NULL;
CREATE INDEX "districts_governorate_active_idx"
  ON "districts"("governorate_code", "is_active", "sort_order");

CREATE TABLE "neighborhoods" (
    "id" TEXT NOT NULL,
    "seq" SERIAL NOT NULL,
    "code" TEXT NOT NULL,
    "governorate_code" TEXT NOT NULL,
    "district_code" TEXT NOT NULL,
    "name_ar" TEXT NOT NULL,
    "name_en" TEXT NOT NULL,
    "is_sample" BOOLEAN NOT NULL DEFAULT true,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "source_name" TEXT,
    "source_ref" TEXT,
    "merged_into_id" TEXT,
    "sort_order" INTEGER NOT NULL DEFAULT 0,
    "version" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "neighborhoods_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "neighborhoods_version_check" CHECK ("version" >= 0),
    CONSTRAINT "neighborhoods_merged_inactive_check"
      CHECK ("merged_into_id" IS NULL OR NOT "is_active"),
    CONSTRAINT "neighborhoods_not_self_merge_check"
      CHECK ("merged_into_id" IS NULL OR "merged_into_id" <> "id")
);
CREATE UNIQUE INDEX "neighborhoods_seq_key" ON "neighborhoods"("seq");
CREATE UNIQUE INDEX "neighborhoods_gov_district_code_key"
  ON "neighborhoods"("governorate_code", "district_code", "code");
CREATE INDEX "neighborhoods_gov_district_active_idx"
  ON "neighborhoods"("governorate_code", "district_code", "is_active", "sort_order");
CREATE INDEX "neighborhoods_name_ar_idx" ON "neighborhoods"("name_ar");
CREATE INDEX "neighborhoods_name_en_idx" ON "neighborhoods"("name_en");
ALTER TABLE "neighborhoods" ADD CONSTRAINT "neighborhoods_governorate_code_fkey"
    FOREIGN KEY ("governorate_code") REFERENCES "governorates"("code")
    ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "neighborhoods" ADD CONSTRAINT "neighborhoods_district_fkey"
    FOREIGN KEY ("governorate_code", "district_code")
    REFERENCES "districts"("governorate_code", "code")
    ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE TABLE "region_audit_log" (
    "id" TEXT NOT NULL,
    "seq" SERIAL NOT NULL,
    "entity_type" TEXT NOT NULL,
    "entity_key" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "actor_user_id" TEXT NOT NULL,
    "actor_role" TEXT NOT NULL,
    "reason" TEXT,
    "before_json" TEXT,
    "after_json" TEXT,
    "at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "region_audit_log_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "region_audit_log_seq_key" ON "region_audit_log"("seq");
CREATE INDEX "region_audit_log_entity_idx"
  ON "region_audit_log"("entity_type", "entity_key", "seq");
CREATE INDEX "region_audit_log_action_at_idx"
  ON "region_audit_log"("action", "at");

CREATE TABLE "region_import_batches" (
    "id" TEXT NOT NULL,
    "seq" SERIAL NOT NULL,
    "idempotency_key" TEXT NOT NULL,
    "fingerprint" TEXT NOT NULL,
    "row_count" INTEGER NOT NULL,
    "created_count" INTEGER NOT NULL,
    "updated_count" INTEGER NOT NULL,
    "actor_user_id" TEXT NOT NULL,
    "reason" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "region_import_batches_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "region_import_batches_counts_check"
      CHECK ("row_count" >= 0 AND "created_count" >= 0 AND "updated_count" >= 0)
);
CREATE UNIQUE INDEX "region_import_batches_seq_key" ON "region_import_batches"("seq");
CREATE UNIQUE INDEX "region_import_batches_idempotency_key_key"
  ON "region_import_batches"("idempotency_key");

ALTER TABLE "sellers" ADD COLUMN "neighborhood_id" TEXT;
ALTER TABLE "sellers" ADD CONSTRAINT "sellers_neighborhood_id_fkey"
    FOREIGN KEY ("neighborhood_id") REFERENCES "neighborhoods"("id")
    ON DELETE RESTRICT ON UPDATE CASCADE;
CREATE INDEX "sellers_neighborhood_id_idx" ON "sellers"("neighborhood_id");

ALTER TABLE "seller_applications" ADD COLUMN "neighborhood_id" TEXT;
ALTER TABLE "seller_applications" ADD CONSTRAINT "seller_applications_neighborhood_id_fkey"
    FOREIGN KEY ("neighborhood_id") REFERENCES "neighborhoods"("id")
    ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "customer_addresses" ADD COLUMN "neighborhood_id" TEXT;
ALTER TABLE "customer_addresses" ADD CONSTRAINT "customer_addresses_neighborhood_id_fkey"
    FOREIGN KEY ("neighborhood_id") REFERENCES "neighborhoods"("id")
    ON DELETE RESTRICT ON UPDATE CASCADE;
CREATE INDEX "customer_addresses_neighborhood_id_idx"
  ON "customer_addresses"("neighborhood_id");

ALTER TABLE "delivery_fee_rules" ADD COLUMN "neighborhood_id" TEXT;
ALTER TABLE "delivery_fee_rules" ADD CONSTRAINT "delivery_fee_rules_neighborhood_id_fkey"
    FOREIGN KEY ("neighborhood_id") REFERENCES "neighborhoods"("id")
    ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "delivery_fee_rules" ADD CONSTRAINT "delivery_fee_rules_neighborhood_scope_check"
  CHECK ("neighborhood_id" IS NULL OR ("governorate_code" IS NOT NULL AND "district_code" IS NOT NULL));
CREATE INDEX "delivery_fee_rules_neighborhood_active_idx"
  ON "delivery_fee_rules"("neighborhood_id", "is_active");
-- قيد التداخل يشمل الحي حتى لا تتعارض قاعدتا حي نشطتان لنفس النطاق.
ALTER TABLE "delivery_fee_rules" DROP CONSTRAINT "delivery_fee_rules_no_active_overlap";
ALTER TABLE "delivery_fee_rules" ADD CONSTRAINT "delivery_fee_rules_no_active_overlap"
    EXCLUDE USING gist (
        (COALESCE("governorate_code", '')) WITH =,
        (COALESCE("district_code", '')) WITH =,
        (COALESCE("neighborhood_id", '')) WITH =,
        (COALESCE("zone_id", '')) WITH =,
        (COALESCE("seller_id", '')) WITH =,
        (COALESCE("category_id", '')) WITH =,
        (tstzrange("effective_from",
                   COALESCE("effective_until", 'infinity'::timestamptz),
                   '[)')) WITH &&
    ) WHERE ("is_active");

-- لقطات أسماء المناطق في الطلب (بلا FK: لا تتغير بدمج/نقل/تسمية).
ALTER TABLE "orders" ADD COLUMN "delivery_fee_neighborhood_id" TEXT;
ALTER TABLE "orders" ADD COLUMN "snapshot_governorate_name_ar" TEXT;
ALTER TABLE "orders" ADD COLUMN "snapshot_governorate_name_en" TEXT;
ALTER TABLE "orders" ADD COLUMN "snapshot_district_name_ar" TEXT;
ALTER TABLE "orders" ADD COLUMN "snapshot_district_name_en" TEXT;
ALTER TABLE "orders" ADD COLUMN "snapshot_neighborhood_id" TEXT;
ALTER TABLE "orders" ADD COLUMN "snapshot_neighborhood_code" TEXT;
ALTER TABLE "orders" ADD COLUMN "snapshot_neighborhood_name_ar" TEXT;
ALTER TABLE "orders" ADD COLUMN "snapshot_neighborhood_name_en" TEXT;
