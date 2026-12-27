-- الدفعة 80: مطالبة إشعار انتهاء إعلان متجر نشط مرة واحدة للبائع.
ALTER TABLE "seller_announcements"
  ADD COLUMN "expiry_notified_at" TIMESTAMPTZ(6);

-- لا أثر رجعي: إعلانات انتهت قبل الترحيلة تُطالب صامتة.
UPDATE "seller_announcements"
SET "expiry_notified_at" = "ends_at"
WHERE "ends_at" <= now();

CREATE INDEX "seller_announcements_expiry_notified_at_ends_at_idx"
  ON "seller_announcements" ("expiry_notified_at", "ends_at");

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
        'seller_announcement_expired'
    ));
