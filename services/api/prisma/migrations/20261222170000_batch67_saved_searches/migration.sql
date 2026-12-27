-- الدفعة 67: بحث محفوظ بتنبيه منتج مطابق عند أول نشر فعلي.
-- جداول جديدة فارغة (Seed بلا بحوث محفوظة) فلا أثر رجعي؛
-- المطابقة مطالبة فريدة لكل بحث/منتج داخل معاملة النشر.
CREATE TABLE "customer_saved_searches" (
    "id" TEXT NOT NULL,
    "seq" SERIAL NOT NULL,
    "customer_id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "query_text" TEXT NOT NULL DEFAULT '',
    "normalized_query" TEXT NOT NULL DEFAULT '',
    "category_id" TEXT,
    "category_name_ar" TEXT,
    "category_name_en" TEXT,
    "governorate_code" TEXT,
    "governorate_name_ar" TEXT,
    "governorate_name_en" TEXT,
    "district_code" TEXT,
    "district_name_ar" TEXT,
    "district_name_en" TEXT,
    "min_price_yer" INTEGER,
    "max_price_yer" INTEGER,
    "min_rating" DOUBLE PRECISION,
    "in_stock_only" BOOLEAN NOT NULL DEFAULT false,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "alert_count" INTEGER NOT NULL DEFAULT 0,
    "last_alerted_at" TIMESTAMPTZ(6),
    "version" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,
    CONSTRAINT "customer_saved_searches_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "customer_saved_searches_name_check"
        CHECK (char_length("name") BETWEEN 1 AND 60),
    CONSTRAINT "customer_saved_searches_query_check"
        CHECK (char_length("query_text") <= 100
           AND char_length("normalized_query") <= 100),
    CONSTRAINT "customer_saved_searches_price_check"
        CHECK (("min_price_yer" IS NULL OR "min_price_yer" >= 0)
           AND ("max_price_yer" IS NULL OR "max_price_yer" >= 0)
           AND ("min_price_yer" IS NULL OR "max_price_yer" IS NULL
                OR "min_price_yer" <= "max_price_yer")),
    CONSTRAINT "customer_saved_searches_rating_check"
        CHECK ("min_rating" IS NULL
               OR ("min_rating" >= 1 AND "min_rating" <= 5)),
    CONSTRAINT "customer_saved_searches_alert_count_check"
        CHECK ("alert_count" >= 0 AND "version" >= 0),
    CONSTRAINT "customer_saved_searches_district_check"
        CHECK ("district_code" IS NULL OR "governorate_code" IS NOT NULL)
);
CREATE UNIQUE INDEX "customer_saved_searches_seq_key"
    ON "customer_saved_searches"("seq");
CREATE INDEX "customer_saved_searches_customer_id_seq_idx"
    ON "customer_saved_searches"("customer_id", "seq" DESC);
CREATE INDEX "customer_saved_searches_is_active_seq_idx"
    ON "customer_saved_searches"("is_active", "seq");
ALTER TABLE "customer_saved_searches"
    ADD CONSTRAINT "customer_saved_searches_customer_id_fkey"
    FOREIGN KEY ("customer_id") REFERENCES "users"("id")
    ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "customer_saved_search_matches" (
    "seq" SERIAL NOT NULL,
    "search_id" TEXT NOT NULL,
    "customer_id" TEXT NOT NULL,
    "product_id" TEXT NOT NULL,
    "matched_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "customer_saved_search_matches_pkey"
        PRIMARY KEY ("search_id", "product_id")
);
CREATE UNIQUE INDEX "customer_saved_search_matches_seq_key"
    ON "customer_saved_search_matches"("seq");
CREATE INDEX "customer_saved_search_matches_customer_id_seq_idx"
    ON "customer_saved_search_matches"("customer_id", "seq" DESC);
CREATE INDEX "customer_saved_search_matches_product_id_idx"
    ON "customer_saved_search_matches"("product_id");
ALTER TABLE "customer_saved_search_matches"
    ADD CONSTRAINT "customer_saved_search_matches_search_id_fkey"
    FOREIGN KEY ("search_id") REFERENCES "customer_saved_searches"("id")
    ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "customer_saved_search_matches"
    ADD CONSTRAINT "customer_saved_search_matches_customer_id_fkey"
    FOREIGN KEY ("customer_id") REFERENCES "users"("id")
    ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "customer_saved_search_matches"
    ADD CONSTRAINT "customer_saved_search_matches_product_id_fkey"
    FOREIGN KEY ("product_id") REFERENCES "products"("id")
    ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "customer_saved_search_audit_log" (
    "id" TEXT NOT NULL,
    "seq" SERIAL NOT NULL,
    "customer_id" TEXT NOT NULL,
    "search_id_snapshot" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "customer_saved_search_audit_log_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "customer_saved_search_audit_log_action_check"
        CHECK ("action" IN (
            'saved_search_created', 'saved_search_updated',
            'saved_search_activated', 'saved_search_deactivated',
            'saved_search_deleted'
        ))
);
CREATE UNIQUE INDEX "customer_saved_search_audit_log_seq_key"
    ON "customer_saved_search_audit_log"("seq");
CREATE INDEX "customer_saved_search_audit_log_customer_id_seq_idx"
    ON "customer_saved_search_audit_log"("customer_id", "seq" DESC);
CREATE INDEX "customer_saved_search_audit_log_search_id_snapshot_seq_idx"
    ON "customer_saved_search_audit_log"("search_id_snapshot", "seq" DESC);
ALTER TABLE "customer_saved_search_audit_log"
    ADD CONSTRAINT "customer_saved_search_audit_log_customer_id_fkey"
    FOREIGN KEY ("customer_id") REFERENCES "users"("id")
    ON DELETE RESTRICT ON UPDATE CASCADE;
