-- الدفعة 85: تمديد/تقصير نهاية إعلان متجر نشط من البائع.
-- النهاية المعدّلة تحكم إشعار الانتهاء القائم (80) وحده،
-- ولا إعادة إشعار للمتابعين عند التعديل.
ALTER TABLE "seller_announcement_audit_log"
  ADD COLUMN "previous_ends_at" TIMESTAMPTZ(6);
ALTER TABLE "seller_announcement_audit_log"
    DROP CONSTRAINT "seller_announcement_audit_log_action_check",
    ADD CONSTRAINT "seller_announcement_audit_log_action_check"
    CHECK ("action" IN (
        'seller_announcement_published',
        'seller_announcement_scheduled',
        'seller_announcement_activated',
        'seller_announcement_ended',
        'seller_announcement_hidden',
        'seller_announcement_edited',
        'seller_announcement_cancelled',
        'seller_announcement_expired',
        'seller_announcement_active_end_adjusted'
    ));
