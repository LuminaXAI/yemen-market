-- الدفعة 74: جدولة إعلان متجر مستقبلية؛ إشعار المتابعين عند
-- بدء الإعلان فعلياً لا عند إنشائه، بمطالبة notified_at ذرية.
ALTER TABLE "seller_announcements"
    ADD COLUMN "notified_at" TIMESTAMPTZ(6);
-- القائم المنشور أُشعر متابعوه عند نشره في الدفعة 71.
UPDATE "seller_announcements"
    SET "notified_at" = "starts_at"
    WHERE "status" = 'published';
CREATE INDEX "seller_announcements_due_idx"
    ON "seller_announcements"("status", "starts_at", "notified_at");
ALTER TABLE "seller_announcement_audit_log"
    DROP CONSTRAINT "seller_announcement_audit_log_action_check";
ALTER TABLE "seller_announcement_audit_log"
    ADD CONSTRAINT "seller_announcement_audit_log_action_check"
    CHECK ("action" IN (
        'seller_announcement_published',
        'seller_announcement_scheduled',
        'seller_announcement_activated',
        'seller_announcement_ended',
        'seller_announcement_hidden'
    ));
