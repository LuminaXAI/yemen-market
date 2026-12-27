-- الدفعة 146: نسخ البائع إغلاقه المنتهي أو
-- الملغي مجدولاً مستقبلياً. تمديد قيد أفعال
-- تدقيق الإغلاق بفعل النسخ.
ALTER TABLE "seller_closure_audit_log"
    DROP CONSTRAINT "seller_closure_audit_log_action_check",
    ADD CONSTRAINT "seller_closure_audit_log_action_check"
    CHECK ("action" IN (
        'created', 'cancelled', 'ended_early',
        'closure_started', 'closure_ended', 'edited',
        'active_end_adjusted', 'duplicated'
    ));
