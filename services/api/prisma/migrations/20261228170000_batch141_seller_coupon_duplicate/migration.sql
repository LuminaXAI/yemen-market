-- الدفعة 141: نسخ البائع كوبونه برمز جديد
-- معطَّلاً. فهرس نطاق تدقيق النسخ.
CREATE INDEX IF NOT EXISTS
  "coupon_management_audit_action_code_idx"
  ON "coupon_management_audit_log" ("action", "coupon_code");
ALTER TABLE "coupon_management_audit_log"
  DROP CONSTRAINT "coupon_management_audit_action_valid";
ALTER TABLE "coupon_management_audit_log"
  ADD CONSTRAINT "coupon_management_audit_action_valid"
  CHECK ("action" IN ('coupon_created', 'coupon_updated',
    'coupon_deactivated', 'coupon_activated', 'coupon_duplicated'));
