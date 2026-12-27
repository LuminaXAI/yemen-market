-- الدفعة 24: مركز إشعارات وتفضيلات — فئات وأولوية وأرشفة وروابط
-- داخلية آمنة وحالة تسليم (كتم/هدوء/ملخص)، تفضيلات داخلية فقط،
-- قوالب عربية بمتغيرات آمنة، رسائل Outbox ميتة، وتدقيق.
-- الحرج (أمان ومال) لا يُكتم خادمياً. لا SMS/FCM حقيقي.

ALTER TABLE "notifications"
  ADD COLUMN "category" TEXT NOT NULL DEFAULT 'order',
  ADD COLUMN "priority" TEXT NOT NULL DEFAULT 'normal',
  ADD COLUMN "body_ar" TEXT,
  ADD COLUMN "body_en" TEXT,
  ADD COLUMN "link_path" TEXT,
  ADD COLUMN "entity_type" TEXT,
  ADD COLUMN "entity_id" TEXT,
  ADD COLUMN "template_key" TEXT,
  ADD COLUMN "delivery_state" TEXT NOT NULL DEFAULT 'delivered',
  ADD COLUMN "available_at" TIMESTAMPTZ(6),
  ADD COLUMN "archived_at" TIMESTAMPTZ(6);

-- تصنيف القائم بحسب النوع (مرآة notification-categories.ts).
UPDATE "notifications" SET "category" = CASE
  WHEN "type" LIKE 'security_%' THEN 'security'
  WHEN "type" LIKE 'payment_%' OR "type" LIKE 'refund_%'
    OR "type" LIKE 'seller_payable%' OR "type" LIKE 'seller_debit%'
    OR "type" LIKE 'seller_settlement%' THEN 'payment'
  WHEN "type" LIKE 'shipment%' OR "type" LIKE 'delivery%'
    OR "type" LIKE 'return_pickup%' THEN 'delivery'
  WHEN "type" LIKE 'support_%' OR "type" LIKE 'dispute%' THEN 'support'
  WHEN "type" LIKE 'stock_%' OR "type" LIKE 'favorite_%' THEN 'inventory'
  WHEN "type" LIKE 'seller_application%' OR "type" LIKE 'product_review%'
    THEN 'seller'
  ELSE 'order' END;

UPDATE "notifications" SET "priority" = 'critical'
WHERE "category" = 'security'
   OR "type" IN ('payment_approved','payment_rejected','payment_refunded',
     'payment_expired','payment_refund_pending','refund_approved',
     'refund_executed','seller_payable_reversed','seller_debit_repaid');

UPDATE "notifications"
SET "link_path" = '/orders/' || "order_id",
    "entity_type" = 'order', "entity_id" = "order_id"
WHERE "order_id" IS NOT NULL;
UPDATE "notifications"
SET "link_path" = '/shipments/' || "shipment_id",
    "entity_type" = 'shipment', "entity_id" = "shipment_id"
WHERE "shipment_id" IS NOT NULL AND "order_id" IS NULL;

ALTER TABLE "notifications"
  ADD CONSTRAINT "notifications_category_check"
    CHECK ("category" IN ('order','payment','delivery','seller','support','security','inventory')),
  ADD CONSTRAINT "notifications_priority_check"
    CHECK ("priority" IN ('normal','critical')),
  ADD CONSTRAINT "notifications_delivery_state_check"
    CHECK ("delivery_state" IN ('delivered','suppressed','quiet_held','digest_pending')),
  ADD CONSTRAINT "notifications_link_path_check"
    CHECK ("link_path" IS NULL OR "link_path" ~ '^/[a-z0-9][a-z0-9/_-]*$');

CREATE INDEX "notifications_user_id_category_archived_at_created_at_idx"
  ON "notifications"("user_id", "category", "archived_at", "created_at" DESC);
CREATE INDEX "notifications_user_id_delivery_state_available_at_idx"
  ON "notifications"("user_id", "delivery_state", "available_at");

ALTER TABLE "outbox_events" ADD COLUMN "dead_at" TIMESTAMPTZ(6);
-- حالة failed القديمة (DB-6) تصبح رسالة ميتة صريحة بلا حذف.
UPDATE "outbox_events" SET "status" = 'dead', "dead_at" = "updated_at"
WHERE "status" = 'failed';
ALTER TABLE "outbox_events" DROP CONSTRAINT "outbox_events_status_valid";
ALTER TABLE "outbox_events"
  ADD CONSTRAINT "outbox_events_status_check"
    CHECK ("status" IN ('pending','processing','processed','dead'));
CREATE INDEX "outbox_events_status_attempts_seq_idx"
  ON "outbox_events"("status", "attempts", "seq");

CREATE TABLE "notification_preferences" (
  "user_id" TEXT NOT NULL,
  "muted_categories" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  "quiet_enabled" BOOLEAN NOT NULL DEFAULT false,
  "quiet_start_minute" INTEGER NOT NULL DEFAULT 1320,
  "quiet_end_minute" INTEGER NOT NULL DEFAULT 420,
  "timezone" TEXT NOT NULL DEFAULT 'Asia/Aden',
  "digest_mode" TEXT NOT NULL DEFAULT 'off',
  "digest_hour" INTEGER NOT NULL DEFAULT 9,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "notification_preferences_pkey" PRIMARY KEY ("user_id"),
  CONSTRAINT "notification_preferences_quiet_check"
    CHECK ("quiet_start_minute" BETWEEN 0 AND 1439
       AND "quiet_end_minute" BETWEEN 0 AND 1439
       AND "quiet_start_minute" <> "quiet_end_minute"),
  CONSTRAINT "notification_preferences_digest_check"
    CHECK ("digest_mode" IN ('off','daily') AND "digest_hour" BETWEEN 0 AND 23),
  CONSTRAINT "notification_preferences_no_security_mute"
    CHECK (NOT ('security' = ANY("muted_categories")))
);
ALTER TABLE "notification_preferences"
  ADD CONSTRAINT "notification_preferences_user_id_fkey"
  FOREIGN KEY ("user_id") REFERENCES "users"("id")
  ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "notification_templates" (
  "id" TEXT NOT NULL,
  "seq" SERIAL NOT NULL,
  "key" TEXT NOT NULL,
  "category" TEXT NOT NULL,
  "title_ar" TEXT NOT NULL,
  "body_ar" TEXT NOT NULL,
  "title_en" TEXT NOT NULL,
  "body_en" TEXT NOT NULL,
  "variables" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  "is_active" BOOLEAN NOT NULL DEFAULT true,
  "is_demo" BOOLEAN NOT NULL DEFAULT false,
  "version" INTEGER NOT NULL DEFAULT 0,
  "created_by_user_id" TEXT,
  "updated_by_user_id" TEXT,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "notification_templates_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "notification_templates_category_check"
    CHECK ("category" IN ('order','payment','delivery','seller','support','security','inventory'))
);
CREATE UNIQUE INDEX "notification_templates_seq_key" ON "notification_templates"("seq");
CREATE UNIQUE INDEX "notification_templates_key_key" ON "notification_templates"("key");
CREATE INDEX "notification_templates_category_is_active_seq_idx"
  ON "notification_templates"("category", "is_active", "seq");

CREATE TABLE "notification_audit_log" (
  "id" TEXT NOT NULL,
  "seq" SERIAL NOT NULL,
  "action" TEXT NOT NULL,
  "actor_user_id" TEXT,
  "actor_role" TEXT,
  "entity_type" TEXT NOT NULL,
  "entity_id" TEXT NOT NULL,
  "reason" TEXT,
  "metadata" JSONB NOT NULL DEFAULT '{}',
  "at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "notification_audit_log_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "notification_audit_log_seq_key" ON "notification_audit_log"("seq");
CREATE INDEX "notification_audit_log_entity_type_entity_id_at_idx"
  ON "notification_audit_log"("entity_type", "entity_id", "at" DESC);
CREATE INDEX "notification_audit_log_actor_user_id_at_idx"
  ON "notification_audit_log"("actor_user_id", "at" DESC);
CREATE INDEX "notification_audit_log_action_at_idx"
  ON "notification_audit_log"("action", "at" DESC);
ALTER TABLE "notification_audit_log"
  ADD CONSTRAINT "notification_audit_log_actor_user_id_fkey"
  FOREIGN KEY ("actor_user_id") REFERENCES "users"("id")
  ON DELETE SET NULL ON UPDATE CASCADE;
