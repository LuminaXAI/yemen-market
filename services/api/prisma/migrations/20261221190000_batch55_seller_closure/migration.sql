-- الدفعة 55: إغلاق متجر البائع المؤقت/وضع الإجازة.
-- الحالة مشتقة من التواريخ بتوقيت الخادم (scheduled/active/
-- ended/cancelled) فلا عمود حالة ولا عمل مجدول للانتهاء.
-- حدود موثقة بقيد قاعدة أيضاً: مدة 15 دقيقة إلى 90 يوماً،
-- رسالة عربية/إنجليزية اختيارية حتى 300 حرف. لا حذف تاريخي:
-- الإلغاء والإنهاء المبكر حقول زمنية، والتدقيق إلحاقي.
-- عدم التداخل يُفرض خادمياً بقفل صف البائع (نفس قفل الإتمام)
-- فلا يحتاج امتداد btree_gist.
CREATE TABLE "seller_closures" (
    "id" TEXT NOT NULL,
    "seq" SERIAL NOT NULL,
    "seller_id" TEXT NOT NULL,
    "starts_at" TIMESTAMPTZ(6) NOT NULL,
    "ends_at" TIMESTAMPTZ(6) NOT NULL,
    "message_ar" TEXT,
    "message_en" TEXT,
    "cancelled_at" TIMESTAMPTZ(6),
    "cancelled_by_user_id" TEXT,
    "ended_at" TIMESTAMPTZ(6),
    "ended_by_user_id" TEXT,
    "created_by_user_id" TEXT NOT NULL,
    "idempotency_key" TEXT,
    "request_fingerprint" TEXT,
    "version" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "seller_closures_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "seller_closures_window_check"
        CHECK ("ends_at" > "starts_at"
            AND "ends_at" - "starts_at" >= INTERVAL '15 minutes'
            AND "ends_at" - "starts_at" <= INTERVAL '90 days'),
    CONSTRAINT "seller_closures_message_check"
        CHECK (("message_ar" IS NULL OR char_length("message_ar") <= 300)
            AND ("message_en" IS NULL OR char_length("message_en") <= 300)),
    CONSTRAINT "seller_closures_version_check" CHECK ("version" >= 0),
    CONSTRAINT "seller_closures_terminal_check"
        CHECK (NOT ("cancelled_at" IS NOT NULL AND "ended_at" IS NOT NULL))
);
CREATE UNIQUE INDEX "seller_closures_seq_key" ON "seller_closures"("seq");
CREATE UNIQUE INDEX "seller_closures_seller_idempotency_key"
    ON "seller_closures"("seller_id", "idempotency_key")
    WHERE "idempotency_key" IS NOT NULL;
CREATE INDEX "seller_closures_seller_starts_idx"
    ON "seller_closures"("seller_id", "starts_at");
CREATE INDEX "seller_closures_seller_ends_idx"
    ON "seller_closures"("seller_id", "ends_at");
CREATE INDEX "seller_closures_seller_seq_idx"
    ON "seller_closures"("seller_id", "seq" DESC);
CREATE INDEX "seller_closures_open_idx"
    ON "seller_closures"("seller_id", "starts_at", "ends_at")
    WHERE "cancelled_at" IS NULL AND "ended_at" IS NULL;
ALTER TABLE "seller_closures"
    ADD CONSTRAINT "seller_closures_seller_id_fkey"
    FOREIGN KEY ("seller_id") REFERENCES "sellers"("id")
    ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE TABLE "seller_closure_audit_log" (
    "id" TEXT NOT NULL,
    "seq" SERIAL NOT NULL,
    "closure_id" TEXT NOT NULL,
    "seller_id" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "actor_user_id" TEXT NOT NULL,
    "actor_role" TEXT NOT NULL,
    "reason" TEXT,
    "metadata" JSONB NOT NULL DEFAULT '{}',
    "at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "seller_closure_audit_log_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "seller_closure_audit_log_action_check"
        CHECK ("action" IN ('created','cancelled','ended_early'))
);
CREATE UNIQUE INDEX "seller_closure_audit_log_seq_key"
    ON "seller_closure_audit_log"("seq");
CREATE INDEX "seller_closure_audit_log_closure_seq_idx"
    ON "seller_closure_audit_log"("closure_id", "seq");
CREATE INDEX "seller_closure_audit_log_seller_seq_idx"
    ON "seller_closure_audit_log"("seller_id", "seq" DESC);
CREATE INDEX "seller_closure_audit_log_action_at_idx"
    ON "seller_closure_audit_log"("action", "at");
ALTER TABLE "seller_closure_audit_log"
    ADD CONSTRAINT "seller_closure_audit_log_closure_id_fkey"
    FOREIGN KEY ("closure_id") REFERENCES "seller_closures"("id")
    ON DELETE RESTRICT ON UPDATE CASCADE;
