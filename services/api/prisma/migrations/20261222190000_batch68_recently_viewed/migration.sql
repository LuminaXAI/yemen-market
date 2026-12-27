-- الدفعة 68: «شاهدته مؤخراً» لعميل مسجل بخصوصية صريحة.
-- جداول جديدة فارغة (Seed بلا مشاهدات)؛ لا تتبع لزائر.
CREATE TABLE "customer_recently_viewed" (
    "seq" SERIAL NOT NULL,
    "customer_id" TEXT NOT NULL,
    "product_id" TEXT NOT NULL,
    "product_name_ar" TEXT NOT NULL,
    "product_name_en" TEXT NOT NULL DEFAULT '',
    "view_count" INTEGER NOT NULL DEFAULT 1,
    "first_viewed_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "last_viewed_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "customer_recently_viewed_pkey"
        PRIMARY KEY ("customer_id", "product_id"),
    CONSTRAINT "customer_recently_viewed_view_count_check"
        CHECK ("view_count" >= 1)
);
CREATE UNIQUE INDEX "customer_recently_viewed_seq_key"
    ON "customer_recently_viewed"("seq");
CREATE INDEX "customer_recently_viewed_customer_last_idx"
    ON "customer_recently_viewed"
    ("customer_id", "last_viewed_at" DESC, "seq" DESC);
CREATE INDEX "customer_recently_viewed_product_id_idx"
    ON "customer_recently_viewed"("product_id");
ALTER TABLE "customer_recently_viewed"
    ADD CONSTRAINT "customer_recently_viewed_customer_id_fkey"
    FOREIGN KEY ("customer_id") REFERENCES "users"("id")
    ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "customer_recently_viewed"
    ADD CONSTRAINT "customer_recently_viewed_product_id_fkey"
    FOREIGN KEY ("product_id") REFERENCES "products"("id")
    ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "customer_recently_viewed_preferences" (
    "customer_id" TEXT NOT NULL,
    "is_paused" BOOLEAN NOT NULL DEFAULT false,
    "version" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,
    CONSTRAINT "customer_recently_viewed_preferences_pkey"
        PRIMARY KEY ("customer_id"),
    CONSTRAINT "customer_recently_viewed_preferences_version_check"
        CHECK ("version" >= 0)
);
ALTER TABLE "customer_recently_viewed_preferences"
    ADD CONSTRAINT "customer_recently_viewed_preferences_customer_id_fkey"
    FOREIGN KEY ("customer_id") REFERENCES "users"("id")
    ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "customer_recently_viewed_audit_log" (
    "id" TEXT NOT NULL,
    "seq" SERIAL NOT NULL,
    "customer_id" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "item_count" INTEGER NOT NULL DEFAULT 0,
    "at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "customer_recently_viewed_audit_log_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "customer_recently_viewed_audit_log_action_check"
        CHECK ("action" IN (
            'recently_viewed_paused', 'recently_viewed_resumed',
            'recently_viewed_cleared'
        )),
    CONSTRAINT "customer_recently_viewed_audit_log_count_check"
        CHECK ("item_count" >= 0)
);
CREATE UNIQUE INDEX "customer_recently_viewed_audit_log_seq_key"
    ON "customer_recently_viewed_audit_log"("seq");
CREATE INDEX "customer_recently_viewed_audit_log_customer_id_seq_idx"
    ON "customer_recently_viewed_audit_log"("customer_id", "seq" DESC);
ALTER TABLE "customer_recently_viewed_audit_log"
    ADD CONSTRAINT "customer_recently_viewed_audit_log_customer_id_fkey"
    FOREIGN KEY ("customer_id") REFERENCES "users"("id")
    ON DELETE RESTRICT ON UPDATE CASCADE;
