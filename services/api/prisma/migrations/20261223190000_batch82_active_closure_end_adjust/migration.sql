-- الدفعة 82: تمديد/تقصير نهاية إغلاق متجر نشط من البائع.
-- فعل تدقيق جديد فقط؛ لا جدول ولا بيانات جديدة، والنهاية
-- المعدّلة تحكم إشعار الانتهاء القائم (79) بلا مطالبة ثانية.
ALTER TABLE "seller_closure_audit_log"
  DROP CONSTRAINT "seller_closure_audit_log_action_check";
ALTER TABLE "seller_closure_audit_log"
  ADD CONSTRAINT "seller_closure_audit_log_action_check"
  CHECK ("action" IN (
    'created', 'cancelled', 'ended_early',
    'closure_started', 'closure_ended', 'edited',
    'active_end_adjusted'
  ));
