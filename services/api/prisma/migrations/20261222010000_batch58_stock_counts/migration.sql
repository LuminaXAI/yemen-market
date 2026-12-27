-- الدفعة 58: جرد مخزون البائع وتسوية الفروقات (cycle count).
-- جلسة بلقطة نظامية ثابتة لكل سطر، عدّ فعلي، تطبيق ذري يرفض
-- كاملاً عند أي تعارض مع اللقطة، حركات مخزون مدققة بمرجع
-- الجلسة، وتدقيق إلحاقي يدخل الموحد بمصدر stock_count.
-- حدود تشغيلية معلنة في الخدمة (500 سطر/5 جلسات مفتوحة).
CREATE TABLE "stock_count_sessions" (
    "id" TEXT NOT NULL,
    "seq" SERIAL NOT NULL,
    "seller_id" TEXT NOT NULL,
    "created_by_user_id" TEXT NOT NULL,
    "scope" TEXT NOT NULL,
    "product_ids" JSONB NOT NULL DEFAULT '[]',
    "status" TEXT NOT NULL DEFAULT 'draft',
    "note" TEXT,
    "version" INTEGER NOT NULL DEFAULT 0,
    "snapshot_at" TIMESTAMPTZ(6) NOT NULL,
    "create_idempotency_key" TEXT,
    "create_request_hash" TEXT,
    "apply_idempotency_key" TEXT,
    "apply_request_hash" TEXT,
    "applied_result" JSONB,
    "applied_at" TIMESTAMPTZ(6),
    "applied_by_user_id" TEXT,
    "cancelled_at" TIMESTAMPTZ(6),
    "cancelled_by_user_id" TEXT,
    "cancel_reason" TEXT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "stock_count_sessions_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "stock_count_sessions_scope_check"
        CHECK ("scope" IN ('all', 'products')),
    CONSTRAINT "stock_count_sessions_status_check"
        CHECK ("status" IN ('draft', 'counting', 'ready', 'applied', 'cancelled')),
    CONSTRAINT "stock_count_sessions_version_check" CHECK ("version" >= 0),
    CONSTRAINT "stock_count_sessions_note_check"
        CHECK ("note" IS NULL OR char_length("note") <= 500),
    CONSTRAINT "stock_count_sessions_cancel_reason_check"
        CHECK ("cancel_reason" IS NULL OR char_length("cancel_reason") <= 500),
    CONSTRAINT "stock_count_sessions_product_ids_check"
        CHECK (jsonb_typeof("product_ids") = 'array'),
    CONSTRAINT "stock_count_sessions_create_key_check"
        CHECK ("create_idempotency_key" IS NULL
            OR char_length("create_idempotency_key") BETWEEN 8 AND 128),
    CONSTRAINT "stock_count_sessions_apply_key_check"
        CHECK ("apply_idempotency_key" IS NULL
            OR char_length("apply_idempotency_key") BETWEEN 8 AND 128),
    CONSTRAINT "stock_count_sessions_create_hash_check"
        CHECK ("create_request_hash" IS NULL
            OR char_length("create_request_hash") = 64),
    CONSTRAINT "stock_count_sessions_apply_hash_check"
        CHECK ("apply_request_hash" IS NULL
            OR char_length("apply_request_hash") = 64),
    CONSTRAINT "stock_count_sessions_applied_check"
        CHECK (("status" = 'applied') = ("applied_at" IS NOT NULL)),
    CONSTRAINT "stock_count_sessions_cancelled_check"
        CHECK (("status" = 'cancelled') = ("cancelled_at" IS NOT NULL))
);
CREATE UNIQUE INDEX "stock_count_sessions_seq_key"
    ON "stock_count_sessions"("seq");
CREATE UNIQUE INDEX "stock_count_sessions_seller_create_key_key"
    ON "stock_count_sessions"("seller_id", "create_idempotency_key");
CREATE UNIQUE INDEX "stock_count_sessions_seller_apply_key_key"
    ON "stock_count_sessions"("seller_id", "apply_idempotency_key");
CREATE INDEX "stock_count_sessions_seller_status_seq_idx"
    ON "stock_count_sessions"("seller_id", "status", "seq" DESC);
CREATE INDEX "stock_count_sessions_seller_seq_idx"
    ON "stock_count_sessions"("seller_id", "seq" DESC);
ALTER TABLE "stock_count_sessions"
    ADD CONSTRAINT "stock_count_sessions_seller_id_fkey"
    FOREIGN KEY ("seller_id") REFERENCES "sellers"("id")
    ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "stock_count_sessions"
    ADD CONSTRAINT "stock_count_sessions_created_by_user_id_fkey"
    FOREIGN KEY ("created_by_user_id") REFERENCES "users"("id")
    ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE TABLE "stock_count_lines" (
    "id" TEXT NOT NULL,
    "seq" SERIAL NOT NULL,
    "session_id" TEXT NOT NULL,
    "product_id" TEXT NOT NULL,
    "variant_id" TEXT NOT NULL,
    "product_sku" TEXT NOT NULL,
    "variant_sku" TEXT NOT NULL,
    "product_name_ar" TEXT NOT NULL,
    "product_name_en" TEXT NOT NULL DEFAULT '',
    "variant_name_ar" TEXT NOT NULL,
    "variant_name_en" TEXT NOT NULL DEFAULT '',
    "system_quantity" INTEGER NOT NULL,
    "counted_quantity" INTEGER,
    "counted_at" TIMESTAMPTZ(6),
    "counted_by_user_id" TEXT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "stock_count_lines_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "stock_count_lines_system_check"
        CHECK ("system_quantity" BETWEEN 0 AND 1000000),
    CONSTRAINT "stock_count_lines_counted_check"
        CHECK ("counted_quantity" IS NULL
            OR "counted_quantity" BETWEEN 0 AND 1000000),
    CONSTRAINT "stock_count_lines_counted_at_check"
        CHECK (("counted_quantity" IS NULL) = ("counted_at" IS NULL))
);
CREATE UNIQUE INDEX "stock_count_lines_seq_key"
    ON "stock_count_lines"("seq");
CREATE UNIQUE INDEX "stock_count_lines_session_variant_key"
    ON "stock_count_lines"("session_id", "variant_id");
CREATE INDEX "stock_count_lines_session_seq_idx"
    ON "stock_count_lines"("session_id", "seq");
CREATE INDEX "stock_count_lines_variant_session_idx"
    ON "stock_count_lines"("variant_id", "session_id");
ALTER TABLE "stock_count_lines"
    ADD CONSTRAINT "stock_count_lines_session_id_fkey"
    FOREIGN KEY ("session_id") REFERENCES "stock_count_sessions"("id")
    ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "stock_count_lines"
    ADD CONSTRAINT "stock_count_lines_product_id_fkey"
    FOREIGN KEY ("product_id") REFERENCES "products"("id")
    ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "stock_count_lines"
    ADD CONSTRAINT "stock_count_lines_variant_id_fkey"
    FOREIGN KEY ("variant_id") REFERENCES "product_variants"("id")
    ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE TABLE "stock_count_audit_log" (
    "id" TEXT NOT NULL,
    "seq" SERIAL NOT NULL,
    "session_id" TEXT NOT NULL,
    "seller_id" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "actor_user_id" TEXT NOT NULL,
    "actor_role" TEXT NOT NULL,
    "from_status" TEXT,
    "to_status" TEXT,
    "reason" TEXT,
    "metadata" JSONB NOT NULL DEFAULT '{}',
    "at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "stock_count_audit_log_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "stock_count_audit_log_reason_check"
        CHECK ("reason" IS NULL OR char_length("reason") <= 500),
    CONSTRAINT "stock_count_audit_log_metadata_check"
        CHECK (jsonb_typeof("metadata") = 'object')
);
CREATE UNIQUE INDEX "stock_count_audit_log_seq_key"
    ON "stock_count_audit_log"("seq");
CREATE INDEX "stock_count_audit_log_session_seq_idx"
    ON "stock_count_audit_log"("session_id", "seq");
CREATE INDEX "stock_count_audit_log_seller_seq_idx"
    ON "stock_count_audit_log"("seller_id", "seq" DESC);
CREATE INDEX "stock_count_audit_log_action_at_idx"
    ON "stock_count_audit_log"("action", "at");
ALTER TABLE "stock_count_audit_log"
    ADD CONSTRAINT "stock_count_audit_log_session_id_fkey"
    FOREIGN KEY ("session_id") REFERENCES "stock_count_sessions"("id")
    ON DELETE RESTRICT ON UPDATE CASCADE;

-- نوع حركة تسوية الجرد في قيود دفتر المخزون (فرق غير صفري بأي إشارة).
ALTER TABLE "stock_movements" DROP CONSTRAINT "stock_movements_type_valid";
ALTER TABLE "stock_movements" ADD CONSTRAINT "stock_movements_type_valid"
  CHECK ("type" IN ('reserve', 'release', 'adjust', 'return_restock',
                     'manual_adjust', 'stock_count_adjust'));
ALTER TABLE "stock_movements" DROP CONSTRAINT "stock_movements_delta_sign";
ALTER TABLE "stock_movements" ADD CONSTRAINT "stock_movements_delta_sign"
  CHECK (("type" = 'reserve' AND "quantity_delta" < 0)
    OR ("type" IN ('release', 'return_restock') AND "quantity_delta" > 0)
    OR ("type" IN ('adjust', 'manual_adjust', 'stock_count_adjust')
        AND "quantity_delta" <> 0));
