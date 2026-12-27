-- الدفعة 29: محتوى عربي مُدار بإصدارات ونشر مجدول وتراجع وتدقيق،
-- وموافقات مستخدم أحداثاً إلحاقية، ولقطة إصدار سياسات في الطلب.
-- السياسات المزروعة مسودات تحتاج مراجعة قانونية؛ لا نص قانوني
-- نهائي مفترض في الترحيلة ولا في Seed.
CREATE TABLE "content_items" (
    "id" TEXT NOT NULL,
    "seq" SERIAL NOT NULL,
    "slug" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "consent_type" TEXT,
    "audience" TEXT NOT NULL DEFAULT 'all',
    "placement" TEXT NOT NULL DEFAULT 'none',
    "sort_order" INTEGER NOT NULL DEFAULT 0,
    "is_demo" BOOLEAN NOT NULL DEFAULT false,
    "created_by_user_id" TEXT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,
    CONSTRAINT "content_items_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "content_items_kind_check" CHECK ("kind" IN ('page','banner','faq','policy')),
    CONSTRAINT "content_items_consent_type_check" CHECK ("consent_type" IS NULL OR "consent_type" IN ('terms','privacy','marketing')),
    CONSTRAINT "content_items_policy_consent_check" CHECK (("kind" = 'policy') = ("consent_type" IS NOT NULL)),
    CONSTRAINT "content_items_audience_check" CHECK ("audience" IN ('all','store','seller','driver','admin')),
    CONSTRAINT "content_items_placement_check" CHECK ("placement" IN ('none','home','checkout','footer','seller_home','driver_home','admin')),
    CONSTRAINT "content_items_slug_check" CHECK ("slug" ~ '^[a-z0-9][a-z0-9-]{1,79}$')
);
CREATE UNIQUE INDEX "content_items_seq_key" ON "content_items"("seq");
CREATE UNIQUE INDEX "content_items_slug_key" ON "content_items"("slug");
CREATE UNIQUE INDEX "content_items_consent_type_key" ON "content_items"("consent_type");
CREATE INDEX "content_items_kind_placement_sort_idx" ON "content_items"("kind","placement","sort_order");
CREATE INDEX "content_items_audience_kind_idx" ON "content_items"("audience","kind");

CREATE TABLE "content_versions" (
    "id" TEXT NOT NULL,
    "seq" SERIAL NOT NULL,
    "item_id" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "title_ar" TEXT NOT NULL,
    "title_en" TEXT,
    "body_html_ar" TEXT NOT NULL,
    "body_html_en" TEXT,
    "body_text_ar" TEXT NOT NULL,
    "excerpt_ar" TEXT,
    "seo_title_ar" TEXT,
    "seo_description_ar" TEXT,
    "link_url" TEXT,
    "link_label_ar" TEXT,
    "status" TEXT NOT NULL DEFAULT 'draft',
    "publish_at" TIMESTAMPTZ(6),
    "expire_at" TIMESTAMPTZ(6),
    "published_at" TIMESTAMPTZ(6),
    "archived_at" TIMESTAMPTZ(6),
    "legal_review_required" BOOLEAN NOT NULL DEFAULT false,
    "legal_review_confirmed_at" TIMESTAMPTZ(6),
    "legal_review_confirmed_by_user_id" TEXT,
    "search_text" TEXT NOT NULL DEFAULT '',
    "revision" INTEGER NOT NULL DEFAULT 0,
    "created_by_user_id" TEXT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,
    CONSTRAINT "content_versions_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "content_versions_status_check" CHECK ("status" IN ('draft','scheduled','published','archived')),
    CONSTRAINT "content_versions_version_check" CHECK ("version" >= 1),
    CONSTRAINT "content_versions_window_check" CHECK ("expire_at" IS NULL OR "publish_at" IS NULL OR "expire_at" > "publish_at"),
    CONSTRAINT "content_versions_published_check" CHECK ("status" NOT IN ('published','scheduled') OR "publish_at" IS NOT NULL)
);
CREATE UNIQUE INDEX "content_versions_seq_key" ON "content_versions"("seq");
CREATE UNIQUE INDEX "content_versions_item_version_key" ON "content_versions"("item_id","version");
CREATE INDEX "content_versions_item_status_publish_idx" ON "content_versions"("item_id","status","publish_at");
CREATE INDEX "content_versions_status_publish_expire_idx" ON "content_versions"("status","publish_at","expire_at");
ALTER TABLE "content_versions" ADD CONSTRAINT "content_versions_item_id_fkey"
    FOREIGN KEY ("item_id") REFERENCES "content_items"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE TABLE "content_audit_logs" (
    "id" TEXT NOT NULL,
    "seq" SERIAL NOT NULL,
    "item_id" TEXT,
    "version_id" TEXT,
    "actor_user_id" TEXT NOT NULL,
    "actor_role" TEXT NOT NULL,
    "admin_role" TEXT,
    "action" TEXT NOT NULL,
    "reason" TEXT,
    "metadata" JSONB NOT NULL DEFAULT '{}',
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "content_audit_logs_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "content_audit_logs_seq_key" ON "content_audit_logs"("seq");
CREATE INDEX "content_audit_logs_item_created_idx" ON "content_audit_logs"("item_id","created_at");
CREATE INDEX "content_audit_logs_actor_created_idx" ON "content_audit_logs"("actor_user_id","created_at");
CREATE INDEX "content_audit_logs_action_created_idx" ON "content_audit_logs"("action","created_at");
ALTER TABLE "content_audit_logs" ADD CONSTRAINT "content_audit_logs_item_id_fkey"
    FOREIGN KEY ("item_id") REFERENCES "content_items"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "content_audit_logs" ADD CONSTRAINT "content_audit_logs_version_id_fkey"
    FOREIGN KEY ("version_id") REFERENCES "content_versions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "content_audit_logs" ADD CONSTRAINT "content_audit_logs_actor_user_id_fkey"
    FOREIGN KEY ("actor_user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE TABLE "user_consent_events" (
    "id" TEXT NOT NULL,
    "seq" SERIAL NOT NULL,
    "user_id" TEXT NOT NULL,
    "consent_type" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "content_version_id" TEXT,
    "version_number" INTEGER,
    "slug" TEXT NOT NULL,
    "source" TEXT NOT NULL DEFAULT 'web',
    "idempotency_key" TEXT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "user_consent_events_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "user_consent_events_type_check" CHECK ("consent_type" IN ('terms','privacy','marketing')),
    CONSTRAINT "user_consent_events_action_check" CHECK ("action" IN ('granted','revoked')),
    CONSTRAINT "user_consent_events_revoke_marketing_only_check" CHECK ("action" <> 'revoked' OR "consent_type" = 'marketing')
);
CREATE UNIQUE INDEX "user_consent_events_seq_key" ON "user_consent_events"("seq");
CREATE UNIQUE INDEX "user_consent_events_user_idempotency_key" ON "user_consent_events"("user_id","idempotency_key");
CREATE INDEX "user_consent_events_user_type_seq_idx" ON "user_consent_events"("user_id","consent_type","seq" DESC);
CREATE INDEX "user_consent_events_type_action_created_idx" ON "user_consent_events"("consent_type","action","created_at");
ALTER TABLE "user_consent_events" ADD CONSTRAINT "user_consent_events_user_id_fkey"
    FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "user_consent_events" ADD CONSTRAINT "user_consent_events_content_version_id_fkey"
    FOREIGN KEY ("content_version_id") REFERENCES "content_versions"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "orders" ADD COLUMN "terms_content_version_id" TEXT;
ALTER TABLE "orders" ADD COLUMN "terms_version" INTEGER;
ALTER TABLE "orders" ADD COLUMN "privacy_content_version_id" TEXT;
ALTER TABLE "orders" ADD COLUMN "privacy_version" INTEGER;
ALTER TABLE "orders" ADD COLUMN "marketing_consented" BOOLEAN;
ALTER TABLE "orders" ADD COLUMN "marketing_version" INTEGER;
