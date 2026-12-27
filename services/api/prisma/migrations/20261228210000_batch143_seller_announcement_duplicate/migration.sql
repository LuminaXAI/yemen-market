-- الدفعة 143: نسخ البائع إعلانه المنتهي أو الملغي
-- إعلاناً مجدولاً مستقبلياً. فعل تدقيق وفهرس نطاق.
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
        'seller_announcement_active_end_adjusted',
        'seller_announcement_stopped_all',
        'seller_announcement_duplicated'
    ));
CREATE INDEX IF NOT EXISTS
  "seller_announcements_seller_status_ends_idx"
  ON "seller_announcements" ("seller_id", "status", "ends_at");
