-- الدفعة 81: تدقيق تعديل إغلاق متجر مجدول قبل بدئه.
ALTER TABLE "seller_closure_audit_log"
  DROP CONSTRAINT "seller_closure_audit_log_action_check";
ALTER TABLE "seller_closure_audit_log"
  ADD CONSTRAINT "seller_closure_audit_log_action_check"
  CHECK ("action" IN (
    'created', 'cancelled', 'ended_early',
    'closure_started', 'closure_ended', 'edited'
  ));
