-- الدفعة 14: تقارير تشغيل وقائمة تحقق إطلاق تجريبي صنعاء.
-- المؤشرات والتنبيهات قراءة حيّة من جداول الأعمال القائمة (لا نسخ
-- أرقام)، وقائمة الإطلاق حالة قرار إدارة صريحة مدقّقة لا تُشتق
-- تلقائياً من بيانات تجريبية موسومة.
CREATE TABLE "launch_checklist_items" (
    "key" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'missing',
    "note" TEXT,
    "decided_by_user_id" TEXT,
    "decided_at" TIMESTAMPTZ(6),
    "version" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "launch_checklist_items_pkey" PRIMARY KEY ("key"),
    CONSTRAINT "launch_checklist_items_status_check"
        CHECK ("status" IN ('missing', 'ready')),
    CONSTRAINT "launch_checklist_items_key_check"
        CHECK ("key" ~ '^[a-z][a-z0-9_]{2,63}$'),
    CONSTRAINT "launch_checklist_items_version_check" CHECK ("version" >= 0),
    CONSTRAINT "launch_checklist_items_decision_check" CHECK (
        ("status" = 'missing' AND "decided_by_user_id" IS NULL AND "decided_at" IS NULL)
        OR ("status" = 'ready' AND "decided_by_user_id" IS NOT NULL AND "decided_at" IS NOT NULL)
    )
);

CREATE TABLE "launch_checklist_audit_log" (
    "id" TEXT NOT NULL,
    "seq" SERIAL NOT NULL,
    "item_key" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "actor_user_id" TEXT NOT NULL,
    "actor_role" TEXT NOT NULL,
    "from_status" TEXT,
    "to_status" TEXT NOT NULL,
    "reason" TEXT,
    "at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "launch_checklist_audit_log_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "launch_checklist_audit_log_action_check"
        CHECK ("action" IN ('marked_ready', 'marked_missing')),
    CONSTRAINT "launch_checklist_audit_log_status_check" CHECK (
        ("from_status" IS NULL OR "from_status" IN ('missing', 'ready'))
        AND "to_status" IN ('missing', 'ready')
    )
);

CREATE UNIQUE INDEX "launch_checklist_audit_log_seq_key"
    ON "launch_checklist_audit_log"("seq");
CREATE INDEX "launch_checklist_items_status_idx"
    ON "launch_checklist_items"("status");
CREATE INDEX "launch_checklist_audit_log_item_key_seq_idx"
    ON "launch_checklist_audit_log"("item_key", "seq");
CREATE INDEX "launch_checklist_audit_log_action_at_idx"
    ON "launch_checklist_audit_log"("action", "at");

-- بنود الإطلاق تبدأ كلها ناقصة؛ لا بند جاهزاً ببيانات تجريبية.
INSERT INTO "launch_checklist_items" ("key") VALUES
    ('transfer_accounts'),
    ('commission'),
    ('return_policy'),
    ('delivery_fees'),
    ('sanaa_districts'),
    ('drivers'),
    ('sellers'),
    ('products'),
    ('hosting'),
    ('backups'),
    ('sms'),
    ('fcm'),
    ('delivery_company')
ON CONFLICT ("key") DO NOTHING;
