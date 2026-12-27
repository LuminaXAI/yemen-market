-- الدفعة 27: مطالبات مزامنة إجراءات عدم الاتصال (مفضلة وسلة فقط).
-- مفتاح عدم تكرار فريد لكل عميل، ونتيجة محفوظة تُعاد عند إعادة الإرسال
-- فلا يتضاعف أثر الإجراء. لا إتمام طلب ولا دفع ولا تحصيل عبر هذا الجدول.
CREATE TABLE "offline_sync_actions" (
    "id" TEXT NOT NULL,
    "seq" SERIAL NOT NULL,
    "customer_id" TEXT NOT NULL,
    "idempotency_key" TEXT NOT NULL,
    "action_type" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "result" JSONB NOT NULL DEFAULT '{}',
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "completed_at" TIMESTAMPTZ(6),

    CONSTRAINT "offline_sync_actions_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "offline_sync_actions_status_check"
        CHECK ("status" IN ('applied', 'conflict', 'rejected'))
);

CREATE UNIQUE INDEX "offline_sync_actions_seq_key"
    ON "offline_sync_actions"("seq");
CREATE UNIQUE INDEX "offline_sync_actions_customer_key_key"
    ON "offline_sync_actions"("customer_id", "idempotency_key");
CREATE INDEX "offline_sync_actions_customer_created_idx"
    ON "offline_sync_actions"("customer_id", "created_at" DESC);

ALTER TABLE "offline_sync_actions"
    ADD CONSTRAINT "offline_sync_actions_customer_id_fkey"
    FOREIGN KEY ("customer_id") REFERENCES "users"("id")
    ON DELETE CASCADE ON UPDATE CASCADE;
