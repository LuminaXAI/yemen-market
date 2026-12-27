-- الدفعة 38: بحث واكتشاف وتصنيفات شجرية متقدمة.
-- تصنيف شجري بحالة ووصف وSEO وقابلية اختيار بائع وإصدار تفاؤلي،
-- قاموس مرادفات بحث شفاف، اقتراحات تصنيف بائع، تدقيق موحد،
-- وفهارس شجرة وبحث بادئة/ثلاثيات. لا بيانات حقيقية مفترضة؛
-- القائم يبقى منشوراً كما كان والتجريبي موسوم is_demo كما هو.

ALTER TABLE "categories"
  ADD COLUMN "description_ar" TEXT,
  ADD COLUMN "description_en" TEXT,
  ADD COLUMN "seo_title_ar" TEXT,
  ADD COLUMN "seo_description_ar" TEXT,
  ADD COLUMN "parent_id" TEXT,
  ADD COLUMN "status" TEXT NOT NULL DEFAULT 'published',
  ADD COLUMN "seller_selectable" BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN "version" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "archived_at" TIMESTAMPTZ(6);
ALTER TABLE "categories" ADD CONSTRAINT "categories_status_check"
  CHECK ("status" IN ('published','draft','archived'));
ALTER TABLE "categories" ADD CONSTRAINT "categories_parent_not_self_check"
  CHECK ("parent_id" IS NULL OR "parent_id" <> "id");
ALTER TABLE "categories" ADD CONSTRAINT "categories_slug_check"
  CHECK ("slug" ~ '^[a-z0-9][a-z0-9-]{0,79}$');
ALTER TABLE "categories" ADD CONSTRAINT "categories_parent_id_fkey"
  FOREIGN KEY ("parent_id") REFERENCES "categories"("id")
  ON DELETE RESTRICT ON UPDATE CASCADE;
CREATE INDEX "categories_parent_status_sort_idx"
  ON "categories"("parent_id", "status", "sort_order", "id");
CREATE INDEX "categories_status_sort_idx"
  ON "categories"("status", "sort_order", "id");

CREATE TABLE "search_synonyms" (
    "id" TEXT NOT NULL,
    "term_ar" TEXT NOT NULL,
    "normalized_term" TEXT NOT NULL,
    "expansion_ar" TEXT NOT NULL,
    "normalized_expansion" TEXT NOT NULL,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "is_demo" BOOLEAN NOT NULL DEFAULT false,
    "version" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "search_synonyms_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "search_synonyms_term_check"
      CHECK (length(btrim("normalized_term")) >= 2
        AND length(btrim("normalized_expansion")) >= 2
        AND "normalized_term" <> "normalized_expansion")
);
CREATE UNIQUE INDEX "search_synonyms_normalized_term_key"
  ON "search_synonyms"("normalized_term");
CREATE INDEX "search_synonyms_active_term_idx"
  ON "search_synonyms"("is_active", "normalized_term");

CREATE TABLE "category_proposals" (
    "id" TEXT NOT NULL,
    "seq" SERIAL NOT NULL,
    "seller_id" TEXT NOT NULL,
    "proposed_by_user_id" TEXT NOT NULL,
    "name_ar" TEXT NOT NULL,
    "name_en" TEXT NOT NULL DEFAULT '',
    "parent_id" TEXT,
    "reason" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "reviewed_by_user_id" TEXT,
    "decision_reason" TEXT,
    "created_category_id" TEXT,
    "version" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "category_proposals_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "category_proposals_status_check"
      CHECK ("status" IN ('pending','approved','rejected')),
    CONSTRAINT "category_proposals_decision_check"
      CHECK (("status" = 'pending' AND "created_category_id" IS NULL)
        OR ("status" = 'approved' AND "created_category_id" IS NOT NULL)
        OR ("status" = 'rejected' AND "created_category_id" IS NULL))
);
CREATE UNIQUE INDEX "category_proposals_seq_key" ON "category_proposals"("seq");
CREATE UNIQUE INDEX "category_proposals_created_category_key"
  ON "category_proposals"("created_category_id");
-- اقتراح معلق واحد بنفس الاسم المطبّع لكل بائع (منع إغراق/تكرار).
CREATE UNIQUE INDEX "category_proposals_pending_name_unique"
  ON "category_proposals"("seller_id", normalize_search_text("name_ar"))
  WHERE "status" = 'pending';
CREATE INDEX "category_proposals_seller_status_idx"
  ON "category_proposals"("seller_id", "status", "seq" DESC);
CREATE INDEX "category_proposals_status_idx"
  ON "category_proposals"("status", "seq" DESC);
ALTER TABLE "category_proposals" ADD CONSTRAINT "category_proposals_seller_id_fkey"
  FOREIGN KEY ("seller_id") REFERENCES "sellers"("id")
  ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "category_proposals" ADD CONSTRAINT "category_proposals_parent_id_fkey"
  FOREIGN KEY ("parent_id") REFERENCES "categories"("id")
  ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "category_proposals" ADD CONSTRAINT "category_proposals_created_category_id_fkey"
  FOREIGN KEY ("created_category_id") REFERENCES "categories"("id")
  ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE TABLE "catalog_taxonomy_audit_log" (
    "id" TEXT NOT NULL,
    "seq" SERIAL NOT NULL,
    "entity_type" TEXT NOT NULL,
    "entity_id" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "actor_user_id" TEXT NOT NULL,
    "actor_role" TEXT NOT NULL,
    "reason" TEXT,
    "metadata" JSONB NOT NULL DEFAULT '{}',
    "at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "catalog_taxonomy_audit_log_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "catalog_taxonomy_audit_log_entity_check"
      CHECK ("entity_type" IN ('category','search_synonym','category_proposal'))
);
CREATE UNIQUE INDEX "catalog_taxonomy_audit_log_seq_key"
  ON "catalog_taxonomy_audit_log"("seq");
CREATE INDEX "catalog_taxonomy_audit_log_entity_idx"
  ON "catalog_taxonomy_audit_log"("entity_type", "entity_id", "seq" DESC);
CREATE INDEX "catalog_taxonomy_audit_log_action_idx"
  ON "catalog_taxonomy_audit_log"("action", "at");

-- فهارس أداء بحث (قياس قبل/بعد في تقرير الدفعة 38):
-- بادئة اسم مطبّع للاقتراحات، تصنيف منشور، واسم تصنيف ثلاثي.
CREATE INDEX "products_name_ar_prefix_idx"
  ON "products" (normalize_search_text("name_ar") text_pattern_ops)
  WHERE "status" = 'published' AND "deleted_at" IS NULL AND "archived_at" IS NULL;
CREATE INDEX "products_published_category_created_idx"
  ON "products"("category_id", "created_at" DESC)
  WHERE "status" = 'published' AND "deleted_at" IS NULL AND "archived_at" IS NULL;
CREATE INDEX "categories_name_ar_trgm_idx"
  ON "categories" USING GIN (normalize_search_text("name_ar") gin_trgm_ops)
  WHERE "status" = 'published';
