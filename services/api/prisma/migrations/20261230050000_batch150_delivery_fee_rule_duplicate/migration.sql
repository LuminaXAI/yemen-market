-- الدفعة 150: نسخ قاعدة رسم توصيل معطَّلة.
-- تمديد قيد أفعال تدقيق الرسوم وفهرس نطاق
-- النسخ المعطَّلة المطابقة.
ALTER TABLE "delivery_fee_audit_log"
    DROP CONSTRAINT "delivery_fee_audit_log_action_check",
    ADD CONSTRAINT "delivery_fee_audit_log_action_check"
    CHECK ("action" IN (
        'created', 'updated', 'activated',
        'deactivated', 'duplicated'
    ));
CREATE INDEX IF NOT EXISTS
  "delivery_fee_rules_inactive_scope_idx"
  ON "delivery_fee_rules"
  ("is_active", "governorate_code", "district_code", "fee_yer");
