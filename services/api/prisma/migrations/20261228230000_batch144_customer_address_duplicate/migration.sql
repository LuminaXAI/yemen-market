-- الدفعة 144: نسخ العميل عنوانه المحفوظ باسم جديد
-- غير افتراضي. فعل تدقيق وفهرس نطاق أسماء العناوين.
ALTER TABLE "customer_address_audit_log"
    DROP CONSTRAINT "customer_address_audit_log_action_check",
    ADD CONSTRAINT "customer_address_audit_log_action_check"
    CHECK ("action" IN ('addresses_deleted_all', 'address_duplicated'));
CREATE INDEX IF NOT EXISTS
  "customer_addresses_customer_label_idx"
  ON "customer_addresses" ("customer_id", "label");
