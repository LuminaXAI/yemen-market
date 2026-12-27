-- الدفعة 104: حذف كل بحوث العميل المحفوظة جماعياً
-- بتدقيق بعدّاد المحذوف وعدم تكرار عند الفراغ
-- (67 حذف واحد، 101 تفعيل/إيقاف الكل).
ALTER TABLE "customer_saved_search_audit_log"
  DROP CONSTRAINT "customer_saved_search_audit_log_action_check";
ALTER TABLE "customer_saved_search_audit_log"
  ADD CONSTRAINT "customer_saved_search_audit_log_action_check"
  CHECK ("action" IN (
    'saved_search_created', 'saved_search_updated',
    'saved_search_activated', 'saved_search_deactivated',
    'saved_search_deleted',
    'saved_searches_activated_all',
    'saved_searches_deactivated_all',
    'saved_searches_deleted_all'
  ));
