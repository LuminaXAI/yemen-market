-- الدفعة 111: حذف كل عناوين العميل المحفوظة
-- بتدقيق بعدّاد فقط بلا أي محتوى عنوان، وعدم
-- تكرار عند الفراغ. جدول تدقيق إلحاقي جديد
-- بقيد فعل، وفهرس عناوين العميل موجود أصلاً.

CREATE TABLE "customer_address_audit_log" (
    "id" TEXT NOT NULL,
    "seq" SERIAL NOT NULL,
    "customer_id" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "deleted_count" INTEGER NOT NULL DEFAULT 0,
    "had_default" BOOLEAN NOT NULL DEFAULT false,
    "at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "customer_address_audit_log_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "customer_address_audit_log_action_check"
        CHECK ("action" IN ('addresses_deleted_all')),
    CONSTRAINT "customer_address_audit_log_deleted_count_check"
        CHECK ("deleted_count" >= 0)
);

CREATE UNIQUE INDEX "customer_address_audit_log_seq_key"
    ON "customer_address_audit_log"("seq");

CREATE INDEX "customer_address_audit_log_customer_id_seq_idx"
    ON "customer_address_audit_log"("customer_id", "seq" DESC);

ALTER TABLE "customer_address_audit_log"
    ADD CONSTRAINT "customer_address_audit_log_customer_id_fkey"
    FOREIGN KEY ("customer_id") REFERENCES "users"("id")
    ON DELETE RESTRICT ON UPDATE CASCADE;
