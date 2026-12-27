-- الدفعة 57: إعادة الطلب (Buy again) من طلب سابق إلى السلة.
-- سجل عملية/تدقيق واحد يُكتب بمعاملة السلة نفسها: مفتاح عدم
-- تكرار اختياري فريد لكل عميل مع بصمة الطلب المصدر ونتيجة
-- لكل عنصر، فإعادة الإرسال ترجع النتيجة الأصلية بلا كمية
-- ثانية. لا طلب جديد ولا حجز مخزون ولا حركة مالية هنا.
CREATE TABLE "order_reorder_operations" (
    "id" TEXT NOT NULL,
    "seq" SERIAL NOT NULL,
    "customer_id" TEXT NOT NULL,
    "order_id" TEXT NOT NULL,
    "idempotency_key" TEXT,
    "request_hash" TEXT NOT NULL,
    "result" JSONB NOT NULL DEFAULT '{}',
    "added_units" INTEGER NOT NULL DEFAULT 0,
    "skipped_lines" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "order_reorder_operations_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "order_reorder_operations_counts_check"
        CHECK ("added_units" >= 0 AND "skipped_lines" >= 0),
    CONSTRAINT "order_reorder_operations_key_check"
        CHECK ("idempotency_key" IS NULL
            OR char_length("idempotency_key") BETWEEN 8 AND 128),
    CONSTRAINT "order_reorder_operations_hash_check"
        CHECK (char_length("request_hash") = 64),
    CONSTRAINT "order_reorder_operations_result_check"
        CHECK (jsonb_typeof("result") = 'object')
);
CREATE UNIQUE INDEX "order_reorder_operations_seq_key"
    ON "order_reorder_operations"("seq");
CREATE UNIQUE INDEX "order_reorder_operations_customer_key_key"
    ON "order_reorder_operations"("customer_id", "idempotency_key");
CREATE INDEX "order_reorder_operations_customer_seq_idx"
    ON "order_reorder_operations"("customer_id", "seq" DESC);
CREATE INDEX "order_reorder_operations_order_seq_idx"
    ON "order_reorder_operations"("order_id", "seq" DESC);
ALTER TABLE "order_reorder_operations"
    ADD CONSTRAINT "order_reorder_operations_customer_id_fkey"
    FOREIGN KEY ("customer_id") REFERENCES "users"("id")
    ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "order_reorder_operations"
    ADD CONSTRAINT "order_reorder_operations_order_id_fkey"
    FOREIGN KEY ("order_id") REFERENCES "orders"("id")
    ON DELETE RESTRICT ON UPDATE CASCADE;
