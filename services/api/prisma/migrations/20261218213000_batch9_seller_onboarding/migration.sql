-- الدفعة 9: تسجيل البائع ذاتياً واعتماد الإدارة على PostgreSQL الدائم.
-- طلب انضمام بحالات pending/approved/rejected/suspended وتدقيق وسبب،
-- وقيود جزئية تمنع طلباً نشطاً مكرراً وتعارض slug/اسم مطبّع بين
-- الطلبات النشطة، وحالة متجر active/suspended على sellers.

-- AlterTable: حقول متجر البائع المعتمد (رابط/حالة/مديرية/تواصل/وصف)
ALTER TABLE "sellers"
  ADD COLUMN "slug" TEXT,
  ADD COLUMN "status" TEXT NOT NULL DEFAULT 'active',
  ADD COLUMN "district_code" TEXT,
  ADD COLUMN "contact_name" TEXT,
  ADD COLUMN "contact_phone" TEXT,
  ADD COLUMN "description_ar" TEXT,
  ADD COLUMN "description_en" TEXT;

ALTER TABLE "sellers"
  ADD CONSTRAINT "sellers_status_check"
    CHECK ("status" IN ('active', 'suspended')),
  ADD CONSTRAINT "sellers_slug_pattern"
    CHECK ("slug" IS NULL OR "slug" ~ '^[a-z0-9]([a-z0-9-]{1,61}[a-z0-9])?$'),
  ADD CONSTRAINT "sellers_contact_phone_pattern"
    CHECK ("contact_phone" IS NULL OR "contact_phone" ~ '^\+9677[0-9]{8}$');

CREATE UNIQUE INDEX "sellers_slug_key" ON "sellers"("slug");
CREATE INDEX "sellers_status_sort_order_id_idx" ON "sellers"("status", "sort_order", "id");
-- اسم متجر مطبّع فريد بين المتاجر القائمة (تعارض الاسم مع طلب نشط
-- يُحسم بقفل استشاري وفحص داخل معاملة الإنشاء/الاعتماد).
CREATE UNIQUE INDEX "sellers_name_ar_normalized_key"
  ON "sellers"(normalize_search_text("name_ar"));

ALTER TABLE "sellers" ADD CONSTRAINT "sellers_governorate_code_district_code_fkey"
  FOREIGN KEY ("governorate_code", "district_code")
  REFERENCES "districts"("governorate_code", "code")
  ON DELETE RESTRICT ON UPDATE CASCADE;

-- CreateTable: طلبات انضمام البائعين
CREATE TABLE "seller_applications" (
    "id" TEXT NOT NULL,
    "seq" SERIAL NOT NULL,
    "user_id" TEXT NOT NULL,
    "store_name_ar" TEXT NOT NULL,
    "store_name_en" TEXT NOT NULL DEFAULT '',
    "slug" TEXT NOT NULL,
    "governorate_code" TEXT NOT NULL,
    "district_code" TEXT NOT NULL,
    "contact_name" TEXT,
    "contact_phone" TEXT NOT NULL,
    "description_ar" TEXT NOT NULL DEFAULT '',
    "description_en" TEXT NOT NULL DEFAULT '',
    "status" TEXT NOT NULL DEFAULT 'pending',
    "seller_id" TEXT,
    "decision_reason_ar" TEXT,
    "decision_reason_en" TEXT,
    "reviewed_by_user_id" TEXT,
    "reviewed_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "seller_applications_pkey" PRIMARY KEY ("id")
);

-- CreateTable: تدقيق قرارات طلب الانضمام
CREATE TABLE "seller_application_audit_log" (
    "id" TEXT NOT NULL,
    "seq" SERIAL NOT NULL,
    "application_id" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "actor_user_id" TEXT NOT NULL,
    "actor_role" TEXT NOT NULL,
    "from_status" TEXT,
    "to_status" TEXT NOT NULL,
    "reason_ar" TEXT,
    "reason_en" TEXT,
    "at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "seller_application_audit_log_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "seller_applications_seq_key" ON "seller_applications"("seq");
CREATE UNIQUE INDEX "seller_applications_seller_id_key" ON "seller_applications"("seller_id");
CREATE INDEX "seller_applications_status_seq_idx" ON "seller_applications"("status", "seq");
CREATE INDEX "seller_applications_user_id_seq_idx" ON "seller_applications"("user_id", "seq");
CREATE INDEX "seller_applications_slug_idx" ON "seller_applications"("slug");
CREATE UNIQUE INDEX "seller_application_audit_log_seq_key" ON "seller_application_audit_log"("seq");
CREATE INDEX "seller_application_audit_log_application_id_seq_idx" ON "seller_application_audit_log"("application_id", "seq");
CREATE INDEX "seller_application_audit_log_action_at_idx" ON "seller_application_audit_log"("action", "at");

-- قيود جزئية: طلب نشط واحد لكل مستخدم، وslug/اسم مطبّع فريدان بين
-- الطلبات النشطة (pending/approved/suspended)؛ الرفض يحرّرهما لإعادة طلب.
CREATE UNIQUE INDEX "seller_applications_one_active_per_user"
  ON "seller_applications"("user_id")
  WHERE "status" IN ('pending', 'approved', 'suspended');
CREATE UNIQUE INDEX "seller_applications_active_slug_key"
  ON "seller_applications"("slug")
  WHERE "status" IN ('pending', 'approved', 'suspended');
CREATE UNIQUE INDEX "seller_applications_active_name_key"
  ON "seller_applications"(normalize_search_text("store_name_ar"))
  WHERE "status" IN ('pending', 'approved', 'suspended');

ALTER TABLE "seller_applications"
  ADD CONSTRAINT "seller_applications_status_check"
    CHECK ("status" IN ('pending', 'approved', 'rejected', 'suspended')),
  ADD CONSTRAINT "seller_applications_slug_pattern"
    CHECK ("slug" ~ '^[a-z0-9]([a-z0-9-]{1,61}[a-z0-9])?$'),
  ADD CONSTRAINT "seller_applications_contact_phone_pattern"
    CHECK ("contact_phone" ~ '^\+9677[0-9]{8}$'),
  ADD CONSTRAINT "seller_applications_name_nonempty"
    CHECK (length(btrim("store_name_ar")) >= 2),
  ADD CONSTRAINT "seller_applications_seller_link_check"
    CHECK (("status" IN ('approved', 'suspended') AND "seller_id" IS NOT NULL)
        OR ("status" IN ('pending', 'rejected') AND "seller_id" IS NULL)),
  ADD CONSTRAINT "seller_applications_decision_check"
    CHECK (("status" = 'pending' AND "reviewed_at" IS NULL)
        OR ("status" <> 'pending' AND "reviewed_at" IS NOT NULL));

ALTER TABLE "seller_application_audit_log"
  ADD CONSTRAINT "seller_application_audit_action_check"
    CHECK ("action" IN ('submitted', 'approved', 'rejected', 'suspended', 'reactivated')),
  ADD CONSTRAINT "seller_application_audit_status_check"
    CHECK (("from_status" IS NULL OR "from_status" IN ('pending', 'approved', 'rejected', 'suspended'))
       AND "to_status" IN ('pending', 'approved', 'rejected', 'suspended')),
  ADD CONSTRAINT "seller_application_audit_actor_role_check"
    CHECK ("actor_role" IN ('customer', 'seller', 'admin', 'driver'));

ALTER TABLE "seller_applications" ADD CONSTRAINT "seller_applications_user_id_fkey"
  FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "seller_applications" ADD CONSTRAINT "seller_applications_reviewed_by_user_id_fkey"
  FOREIGN KEY ("reviewed_by_user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "seller_applications" ADD CONSTRAINT "seller_applications_seller_id_fkey"
  FOREIGN KEY ("seller_id") REFERENCES "sellers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "seller_applications" ADD CONSTRAINT "seller_applications_governorate_code_district_code_fkey"
  FOREIGN KEY ("governorate_code", "district_code")
  REFERENCES "districts"("governorate_code", "code")
  ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "seller_application_audit_log" ADD CONSTRAINT "seller_application_audit_log_application_id_fkey"
  FOREIGN KEY ("application_id") REFERENCES "seller_applications"("id") ON DELETE CASCADE ON UPDATE CASCADE;
