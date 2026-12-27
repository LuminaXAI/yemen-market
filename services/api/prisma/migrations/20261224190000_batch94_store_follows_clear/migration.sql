-- الدفعة 94: إلغاء متابعة العميل لكل المتاجر دفعة
-- واحدة بتدقيق بعدّاد وعدم تكرار عند الفراغ.
ALTER TABLE "customer_store_follow_audit_log"
  ALTER COLUMN "seller_id_snapshot" DROP NOT NULL,
  ADD COLUMN "cleared_count" INTEGER,
  ADD CONSTRAINT "customer_store_follow_audit_cleared_check"
    CHECK ("cleared_count" IS NULL OR "cleared_count" > 0);
ALTER TABLE "customer_store_follow_audit_log"
  DROP CONSTRAINT "customer_store_follow_audit_log_action_check";
ALTER TABLE "customer_store_follow_audit_log"
  ADD CONSTRAINT "customer_store_follow_audit_log_action_check"
  CHECK ("action" IN (
    'store_followed', 'store_unfollowed',
    'store_follow_muted', 'store_follow_unmuted',
    'store_follows_cleared'
  ));
