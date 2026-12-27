-- الدفعة 101: تفعيل/إيقاف تنبيهات كل بحوث العميل
-- المحفوظة جماعياً بتدقيق بعدّاد المتأثر وعدم تكرار
-- عند بلوغ الحالة كلها (67 بحث واحد).
ALTER TABLE "customer_saved_search_audit_log"
  ALTER COLUMN "search_id_snapshot" DROP NOT NULL,
  ADD COLUMN "affected_count" INTEGER,
  ADD CONSTRAINT "customer_saved_search_audit_affected_check"
    CHECK ("affected_count" IS NULL OR "affected_count" > 0);
ALTER TABLE "customer_saved_search_audit_log"
  DROP CONSTRAINT "customer_saved_search_audit_log_action_check";
ALTER TABLE "customer_saved_search_audit_log"
  ADD CONSTRAINT "customer_saved_search_audit_log_action_check"
  CHECK ("action" IN (
    'saved_search_created', 'saved_search_updated',
    'saved_search_activated', 'saved_search_deactivated',
    'saved_search_deleted',
    'saved_searches_activated_all',
    'saved_searches_deactivated_all'
  ));
