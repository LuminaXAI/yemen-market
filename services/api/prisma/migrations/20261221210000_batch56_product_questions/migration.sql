-- الدفعة 56: أسئلة المنتج قبل الشراء وإجابات البائع.
-- عميل مسجل يسأل عن منتج منشور لبائع نشط (الإغلاق المؤقت
-- لا يمنع السؤال)، وبائع المنتج وحده يجيب. الحالات:
-- pending/answered/hidden (بقرار إدارة وسبب، مع حفظ الحالة
-- قبل الإخفاء)/deleted (حذف منطقي من العميل قبل الإجابة).
-- لا حذف فيزيائي ولا بيانات تواصل: منع التواصل/HTML خادمي،
-- وقيود القاعدة هنا للطول والحالة واتساق الإجابة/الإخفاء.
CREATE TABLE "product_questions" (
    "id" TEXT NOT NULL,
    "seq" SERIAL NOT NULL,
    "product_id" TEXT NOT NULL,
    "seller_id" TEXT NOT NULL,
    "customer_id" TEXT NOT NULL,
    "question_text" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "answer_text" TEXT,
    "answered_by_user_id" TEXT,
    "answered_at" TIMESTAMPTZ(6),
    "answer_edited_count" INTEGER NOT NULL DEFAULT 0,
    "question_edited_count" INTEGER NOT NULL DEFAULT 0,
    "hidden_by_user_id" TEXT,
    "hidden_reason" TEXT,
    "hidden_at" TIMESTAMPTZ(6),
    "hidden_from_status" TEXT,
    "deleted_at" TIMESTAMPTZ(6),
    "idempotency_key" TEXT,
    "request_fingerprint" TEXT,
    "answer_idempotency_key" TEXT,
    "answer_fingerprint" TEXT,
    "version" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "product_questions_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "product_questions_status_check"
        CHECK ("status" IN ('pending','answered','hidden','deleted')),
    CONSTRAINT "product_questions_question_length_check"
        CHECK (char_length("question_text") BETWEEN 3 AND 500),
    CONSTRAINT "product_questions_answer_length_check"
        CHECK ("answer_text" IS NULL
            OR char_length("answer_text") BETWEEN 2 AND 1000),
    CONSTRAINT "product_questions_answered_check"
        CHECK (("status" <> 'answered'
                AND NOT ("hidden_from_status" = 'answered'))
            OR ("answer_text" IS NOT NULL AND "answered_at" IS NOT NULL
                AND "answered_by_user_id" IS NOT NULL)),
    CONSTRAINT "product_questions_hidden_check"
        CHECK (("status" = 'hidden') = ("hidden_at" IS NOT NULL
            AND "hidden_by_user_id" IS NOT NULL
            AND "hidden_reason" IS NOT NULL
            AND "hidden_from_status" IN ('pending','answered'))),
    CONSTRAINT "product_questions_deleted_check"
        CHECK (("status" = 'deleted') = ("deleted_at" IS NOT NULL)),
    CONSTRAINT "product_questions_version_check"
        CHECK ("version" >= 0 AND "answer_edited_count" >= 0
            AND "question_edited_count" >= 0)
);
CREATE UNIQUE INDEX "product_questions_seq_key"
    ON "product_questions"("seq");
CREATE UNIQUE INDEX "product_questions_customer_idempotency_key"
    ON "product_questions"("customer_id", "idempotency_key");
CREATE INDEX "product_questions_product_status_seq_idx"
    ON "product_questions"("product_id", "status", "seq" DESC);
CREATE INDEX "product_questions_seller_status_seq_idx"
    ON "product_questions"("seller_id", "status", "seq" DESC);
CREATE INDEX "product_questions_customer_seq_idx"
    ON "product_questions"("customer_id", "seq" DESC);
CREATE INDEX "product_questions_status_seq_idx"
    ON "product_questions"("status", "seq" DESC);
ALTER TABLE "product_questions"
    ADD CONSTRAINT "product_questions_product_id_fkey"
    FOREIGN KEY ("product_id") REFERENCES "products"("id")
    ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "product_questions"
    ADD CONSTRAINT "product_questions_seller_id_fkey"
    FOREIGN KEY ("seller_id") REFERENCES "sellers"("id")
    ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "product_questions"
    ADD CONSTRAINT "product_questions_customer_id_fkey"
    FOREIGN KEY ("customer_id") REFERENCES "users"("id")
    ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE TABLE "product_question_reports" (
    "id" TEXT NOT NULL,
    "seq" SERIAL NOT NULL,
    "question_id" TEXT NOT NULL,
    "reporter_user_id" TEXT NOT NULL,
    "reporter_role" TEXT NOT NULL,
    "category" TEXT NOT NULL,
    "details" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'open',
    "decided_by_user_id" TEXT,
    "decided_at" TIMESTAMPTZ(6),
    "decision_reason" TEXT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "product_question_reports_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "product_question_reports_status_check"
        CHECK ("status" IN ('open','actioned','dismissed')),
    CONSTRAINT "product_question_reports_category_check"
        CHECK ("category" IN ('abusive','contact','spam','other')),
    CONSTRAINT "product_question_reports_details_length_check"
        CHECK (char_length("details") BETWEEN 3 AND 1000)
);
CREATE UNIQUE INDEX "product_question_reports_seq_key"
    ON "product_question_reports"("seq");
CREATE UNIQUE INDEX "product_question_reports_question_reporter_key"
    ON "product_question_reports"("question_id", "reporter_user_id");
CREATE INDEX "product_question_reports_status_seq_idx"
    ON "product_question_reports"("status", "seq" DESC);
ALTER TABLE "product_question_reports"
    ADD CONSTRAINT "product_question_reports_question_id_fkey"
    FOREIGN KEY ("question_id") REFERENCES "product_questions"("id")
    ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "product_question_reports"
    ADD CONSTRAINT "product_question_reports_reporter_user_id_fkey"
    FOREIGN KEY ("reporter_user_id") REFERENCES "users"("id")
    ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE TABLE "product_question_audit_log" (
    "id" TEXT NOT NULL,
    "seq" SERIAL NOT NULL,
    "question_id" TEXT NOT NULL,
    "product_id" TEXT NOT NULL,
    "seller_id" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "actor_user_id" TEXT NOT NULL,
    "actor_role" TEXT NOT NULL,
    "from_status" TEXT,
    "to_status" TEXT,
    "reason" TEXT,
    "metadata" JSONB NOT NULL DEFAULT '{}',
    "at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "product_question_audit_log_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "product_question_audit_log_action_check"
        CHECK ("action" IN (
            'question_created','question_edited','question_deleted',
            'answer_created','answer_edited','question_hidden',
            'question_restored','question_reported',
            'report_actioned','report_dismissed'))
);
CREATE UNIQUE INDEX "product_question_audit_log_seq_key"
    ON "product_question_audit_log"("seq");
CREATE INDEX "product_question_audit_log_question_seq_idx"
    ON "product_question_audit_log"("question_id", "seq");
CREATE INDEX "product_question_audit_log_seller_seq_idx"
    ON "product_question_audit_log"("seller_id", "seq" DESC);
CREATE INDEX "product_question_audit_log_action_at_idx"
    ON "product_question_audit_log"("action", "at");
ALTER TABLE "product_question_audit_log"
    ADD CONSTRAINT "product_question_audit_log_question_id_fkey"
    FOREIGN KEY ("question_id") REFERENCES "product_questions"("id")
    ON DELETE RESTRICT ON UPDATE CASCADE;
