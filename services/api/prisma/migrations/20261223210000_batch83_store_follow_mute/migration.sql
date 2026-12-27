-- الدفعة 83: كتم إشعارات متجر متابَع دون إلغاء المتابعة.
-- الكتم يوقف إشعارات منتج جديد وإعلانات المتجر لهذا
-- العميل وحده؛ المتابعة وعدد المتابعين باقيان، وإلغاء
-- المتابعة يحذف الصف فيعود غير مكتوم عند متابعة جديدة.
ALTER TABLE "customer_store_follows"
  ADD COLUMN "notifications_muted" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "notifications_muted_at" TIMESTAMPTZ(6);
CREATE INDEX "customer_store_follows_seller_muted_seq_idx"
  ON "customer_store_follows"("seller_id", "notifications_muted", "seq");
ALTER TABLE "customer_store_follow_audit_log"
  DROP CONSTRAINT "customer_store_follow_audit_log_action_check";
ALTER TABLE "customer_store_follow_audit_log"
  ADD CONSTRAINT "customer_store_follow_audit_log_action_check"
  CHECK ("action" IN (
    'store_followed', 'store_unfollowed',
    'store_follow_muted', 'store_follow_unmuted'
  ));
