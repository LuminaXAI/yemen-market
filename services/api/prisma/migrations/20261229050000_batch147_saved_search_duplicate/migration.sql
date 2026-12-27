-- الدفعة 147: نسخ العميل بحثه المحفوظ باسم
-- جديد معطَّلاً. تمديد قيد أفعال تدقيق البحث
-- المحفوظ وفهرس نطاق أسماء بحوث العميل.
ALTER TABLE "customer_saved_search_audit_log"
    DROP CONSTRAINT "customer_saved_search_audit_log_action_check",
    ADD CONSTRAINT "customer_saved_search_audit_log_action_check"
    CHECK ("action" IN (
        'saved_search_created', 'saved_search_updated',
        'saved_search_activated', 'saved_search_deactivated',
        'saved_search_deleted', 'saved_search_duplicated',
        'saved_searches_activated_all',
        'saved_searches_deactivated_all',
        'saved_searches_deleted_all'
    ));
CREATE INDEX IF NOT EXISTS
  "customer_saved_searches_customer_name_idx"
  ON "customer_saved_searches" ("customer_id", "name");
