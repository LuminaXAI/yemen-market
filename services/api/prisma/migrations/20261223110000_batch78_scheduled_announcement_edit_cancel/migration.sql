-- الدفعة 78: تعديل/إلغاء إعلان متجر مجدول قبل بدئه؛
-- الإلغاء حالة محفوظة لا حذف تاريخ، وتدقيق تعديل/إلغاء.
ALTER TABLE "seller_announcements"
    DROP CONSTRAINT "seller_announcements_status_check",
    ADD CONSTRAINT "seller_announcements_status_check"
    CHECK ("status" IN ('published', 'ended', 'hidden', 'cancelled'));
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
        'seller_announcement_cancelled'
    ));
