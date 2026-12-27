-- الدفعة 71: إعلانات متجر للمتابعين؛ Seed بلا إعلانات.
CREATE TABLE "seller_announcements" (
    "id" TEXT NOT NULL,
    "seq" SERIAL NOT NULL,
    "seller_id" TEXT NOT NULL,
    "title_ar" TEXT NOT NULL,
    "title_en" TEXT,
    "body_ar" TEXT NOT NULL,
    "body_en" TEXT,
    "status" TEXT NOT NULL DEFAULT 'published',
    "starts_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "ends_at" TIMESTAMPTZ(6) NOT NULL,
    "ended_at" TIMESTAMPTZ(6),
    "hidden_reason" TEXT,
    "follower_count" INTEGER NOT NULL DEFAULT 0,
    "notified_count" INTEGER NOT NULL DEFAULT 0,
    "version" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,
    CONSTRAINT "seller_announcements_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "seller_announcements_status_check"
        CHECK ("status" IN ('published', 'ended', 'hidden')),
    CONSTRAINT "seller_announcements_window_check"
        CHECK ("ends_at" > "starts_at"),
    CONSTRAINT "seller_announcements_counts_check"
        CHECK ("follower_count" >= 0 AND "notified_count" >= 0
               AND "version" >= 0)
);
CREATE UNIQUE INDEX "seller_announcements_seq_key"
    ON "seller_announcements"("seq");
CREATE INDEX "seller_announcements_seller_status_ends_idx"
    ON "seller_announcements"("seller_id", "status", "ends_at");
CREATE INDEX "seller_announcements_status_ends_idx"
    ON "seller_announcements"("status", "ends_at");
ALTER TABLE "seller_announcements"
    ADD CONSTRAINT "seller_announcements_seller_id_fkey"
    FOREIGN KEY ("seller_id") REFERENCES "sellers"("id")
    ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "seller_announcement_audit_log" (
    "id" TEXT NOT NULL,
    "seq" SERIAL NOT NULL,
    "announcement_id" TEXT NOT NULL,
    "seller_id" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "actor_user_id" TEXT NOT NULL,
    "actor_role" TEXT NOT NULL,
    "reason" TEXT,
    "at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "seller_announcement_audit_log_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "seller_announcement_audit_log_action_check"
        CHECK ("action" IN (
            'seller_announcement_published',
            'seller_announcement_ended',
            'seller_announcement_hidden'
        ))
);
CREATE UNIQUE INDEX "seller_announcement_audit_log_seq_key"
    ON "seller_announcement_audit_log"("seq");
CREATE INDEX "seller_announcement_audit_log_announcement_seq_idx"
    ON "seller_announcement_audit_log"("announcement_id", "seq" DESC);
CREATE INDEX "seller_announcement_audit_log_seller_seq_idx"
    ON "seller_announcement_audit_log"("seller_id", "seq" DESC);
