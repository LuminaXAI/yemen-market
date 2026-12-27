-- الدفعة 99: كتم/إلغاء كتم إشعارات كل المتاجر
-- المتابَعة دفعة واحدة بتدقيق بعدّاد المتأثر وعدم
-- تكرار عند بلوغ الحالة كلها (83 كتم واحد و94
-- إلغاء متابعة الكل).
ALTER TABLE "customer_store_follow_audit_log"
  ADD COLUMN "affected_count" INTEGER,
  ADD CONSTRAINT "customer_store_follow_audit_affected_check"
    CHECK ("affected_count" IS NULL OR "affected_count" > 0);
ALTER TABLE "customer_store_follow_audit_log"
  DROP CONSTRAINT "customer_store_follow_audit_log_action_check";
ALTER TABLE "customer_store_follow_audit_log"
  ADD CONSTRAINT "customer_store_follow_audit_log_action_check"
  CHECK ("action" IN (
    'store_followed', 'store_unfollowed',
    'store_follow_muted', 'store_follow_unmuted',
    'store_follows_cleared',
    'store_follows_muted_all', 'store_follows_unmuted_all'
  ));
