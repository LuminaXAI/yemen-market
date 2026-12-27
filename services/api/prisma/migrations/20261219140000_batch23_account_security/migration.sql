-- الدفعة 23: أمان حسابات وجلسات — عائلة جلسة Refresh وجهاز تقريبي
-- آمن وخمول/مطلق، حدود OTP وقفل متدرج ببصمات، تغيير هاتف مزدوج،
-- تعطيل/حذف بمهلة، تصدير بيانات، وتدقيق أمني بلا أسرار/هواتف كاملة.

-- حالة الحساب ومهلة الحذف
ALTER TABLE "users" ADD COLUMN "account_status" TEXT NOT NULL DEFAULT 'active';
ALTER TABLE "users" ADD COLUMN "deactivated_at" TIMESTAMPTZ(6);
ALTER TABLE "users" ADD COLUMN "deletion_requested_at" TIMESTAMPTZ(6);
ALTER TABLE "users" ADD COLUMN "deletion_scheduled_at" TIMESTAMPTZ(6);
ALTER TABLE "users" ADD COLUMN "deleted_at" TIMESTAMPTZ(6);
ALTER TABLE "users" ADD CONSTRAINT "users_account_status_check"
  CHECK ("account_status" IN ('active', 'deactivated', 'deletion_pending', 'deleted'));
ALTER TABLE "users" ADD CONSTRAINT "users_account_status_times_check"
  CHECK (
    ("account_status" = 'active' AND "deleted_at" IS NULL)
    OR ("account_status" = 'deactivated' AND "deactivated_at" IS NOT NULL AND "deleted_at" IS NULL)
    OR ("account_status" = 'deletion_pending' AND "deletion_requested_at" IS NOT NULL
        AND "deletion_scheduled_at" IS NOT NULL AND "deleted_at" IS NULL)
    OR ("account_status" = 'deleted' AND "deleted_at" IS NOT NULL)
  );
-- هاتف المحذوف قبر لا رقم حقيقي، ولا يظهر إلا مع حالة deleted.
ALTER TABLE "users" DROP CONSTRAINT "users_phone_format_check";
ALTER TABLE "users" ADD CONSTRAINT "users_phone_format_check"
  CHECK (
    ("account_status" <> 'deleted' AND "phone" ~ '^\+9677[0-9]{8}$')
    OR ("account_status" = 'deleted' AND "phone" ~ '^deleted:[a-z0-9-]{8,}$')
  );
CREATE INDEX "users_account_status_deletion_scheduled_at_idx"
  ON "users"("account_status", "deletion_scheduled_at");

-- OTP: غرض وربط مستخدم/طلب تغيير هاتف
ALTER TABLE "otp_challenges" ADD COLUMN "purpose" TEXT NOT NULL DEFAULT 'login';
ALTER TABLE "otp_challenges" ADD COLUMN "user_id" TEXT;
ALTER TABLE "otp_challenges" ADD COLUMN "request_id" TEXT;
ALTER TABLE "otp_challenges" ADD CONSTRAINT "otp_challenges_purpose_check"
  CHECK ("purpose" IN ('login', 'phone_change_current', 'phone_change_new'));
ALTER TABLE "otp_challenges" ADD CONSTRAINT "otp_challenges_user_id_fkey"
  FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
CREATE INDEX "otp_challenges_phone_purpose_created_at_idx"
  ON "otp_challenges"("phone", "purpose", "created_at" DESC);

-- جلسات Refresh: عائلة وجهاز تقريبي وخمول/مطلق وآخر نشاط
ALTER TABLE "refresh_sessions" ADD COLUMN "family_id" TEXT;
ALTER TABLE "refresh_sessions" ADD COLUMN "device_type" TEXT;
ALTER TABLE "refresh_sessions" ADD COLUMN "browser" TEXT;
ALTER TABLE "refresh_sessions" ADD COLUMN "os" TEXT;
ALTER TABLE "refresh_sessions" ADD COLUMN "ip_prefix" TEXT;
ALTER TABLE "refresh_sessions" ADD COLUMN "device_key" TEXT;
ALTER TABLE "refresh_sessions" ADD COLUMN "access_jti" TEXT;
ALTER TABLE "refresh_sessions" ADD COLUMN "access_expires_at" TIMESTAMPTZ(6);
ALTER TABLE "refresh_sessions" ADD COLUMN "last_seen_at" TIMESTAMPTZ(6);
ALTER TABLE "refresh_sessions" ADD COLUMN "absolute_expires_at" TIMESTAMPTZ(6);
UPDATE "refresh_sessions"
  SET "family_id" = "id", "last_seen_at" = "created_at",
      "absolute_expires_at" = "expires_at";
ALTER TABLE "refresh_sessions" ALTER COLUMN "family_id" SET NOT NULL;
ALTER TABLE "refresh_sessions" ALTER COLUMN "last_seen_at" SET NOT NULL;
ALTER TABLE "refresh_sessions" ALTER COLUMN "last_seen_at" SET DEFAULT CURRENT_TIMESTAMP;
ALTER TABLE "refresh_sessions" ALTER COLUMN "absolute_expires_at" SET NOT NULL;
ALTER TABLE "refresh_sessions" ADD CONSTRAINT "refresh_sessions_device_check"
  CHECK (
    ("device_type" IS NULL OR "device_type" IN ('mobile', 'tablet', 'desktop', 'unknown'))
    AND ("browser" IS NULL OR length("browser") <= 30)
    AND ("os" IS NULL OR length("os") <= 30)
    AND ("ip_prefix" IS NULL OR length("ip_prefix") <= 45)
    AND ("device_key" IS NULL OR length("device_key") >= 32)
  );
ALTER TABLE "refresh_sessions" ADD CONSTRAINT "refresh_sessions_absolute_check"
  CHECK ("absolute_expires_at" >= "expires_at"
     AND "last_seen_at" >= "created_at");
ALTER TABLE "refresh_sessions" DROP CONSTRAINT "refresh_sessions_revoke_check";
ALTER TABLE "refresh_sessions" ADD CONSTRAINT "refresh_sessions_revoke_check"
  CHECK (("revoked_at" IS NULL AND "revoke_reason" IS NULL)
      OR ("revoked_at" IS NOT NULL
          AND "revoke_reason" IN ('rotation', 'logout', 'reuse_detected',
              'staff_suspended', 'staff_revoked', 'staff_promoted',
              'session_revoked', 'logout_others', 'logout_all',
              'phone_changed', 'account_deactivated', 'account_deletion',
              'account_deleted', 'admin_revoked', 'idle_expired',
              'absolute_expired')));
CREATE INDEX "refresh_sessions_family_id_revoked_at_idx"
  ON "refresh_sessions"("family_id", "revoked_at");
CREATE INDEX "refresh_sessions_user_id_family_id_idx"
  ON "refresh_sessions"("user_id", "family_id");

-- تدقيق هوية: أفعال جديدة وهاتف مقنّع فقط من الآن
ALTER TABLE "auth_audit_log" DROP CONSTRAINT "auth_audit_log_action_check";
ALTER TABLE "auth_audit_log" ADD CONSTRAINT "auth_audit_log_action_check"
  CHECK ("action" IN ('otp_requested', 'otp_verified', 'otp_failed',
    'otp_locked', 'user_registered', 'token_refreshed',
    'refresh_reuse_detected', 'logged_out', 'otp_rate_limited',
    'session_revoked', 'sessions_revoked_others', 'sessions_revoked_all',
    'new_device_login', 'account_deactivated', 'account_reactivated',
    'deletion_requested', 'deletion_cancelled', 'phone_changed'));
ALTER TABLE "auth_audit_log" DROP CONSTRAINT "auth_audit_log_phone_check";
ALTER TABLE "auth_audit_log" ADD CONSTRAINT "auth_audit_log_phone_check"
  CHECK ("phone" IS NULL OR "phone" ~ '^\+9677[0-9]{8}$'
      OR "phone" ~ '^\+9677•+[0-9]{2}$');

-- أحداث معدل ببصمات فقط
CREATE TABLE "auth_rate_events" (
    "id" TEXT NOT NULL,
    "seq" SERIAL NOT NULL,
    "kind" TEXT NOT NULL,
    "phone_hash" TEXT,
    "ip_hash" TEXT,
    "user_id" TEXT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "auth_rate_events_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "auth_rate_events_seq_key" ON "auth_rate_events"("seq");
CREATE INDEX "auth_rate_events_kind_phone_hash_created_at_idx"
  ON "auth_rate_events"("kind", "phone_hash", "created_at" DESC);
CREATE INDEX "auth_rate_events_kind_ip_hash_created_at_idx"
  ON "auth_rate_events"("kind", "ip_hash", "created_at" DESC);
CREATE INDEX "auth_rate_events_kind_user_id_created_at_idx"
  ON "auth_rate_events"("kind", "user_id", "created_at" DESC);
CREATE INDEX "auth_rate_events_created_at_idx" ON "auth_rate_events"("created_at");
ALTER TABLE "auth_rate_events" ADD CONSTRAINT "auth_rate_events_kind_check"
  CHECK ("kind" IN ('otp_request', 'otp_verify_fail', 'otp_verify_ok', 'export_request'));
ALTER TABLE "auth_rate_events" ADD CONSTRAINT "auth_rate_events_hash_check"
  CHECK (("phone_hash" IS NULL OR length("phone_hash") >= 32)
     AND ("ip_hash" IS NULL OR length("ip_hash") >= 32));

-- قفل OTP متدرج
CREATE TABLE "otp_lockouts" (
    "phone_hash" TEXT NOT NULL,
    "fail_count" INTEGER NOT NULL DEFAULT 0,
    "lock_level" INTEGER NOT NULL DEFAULT 0,
    "locked_until" TIMESTAMPTZ(6),
    "last_fail_at" TIMESTAMPTZ(6),
    "updated_at" TIMESTAMPTZ(6) NOT NULL,
    CONSTRAINT "otp_lockouts_pkey" PRIMARY KEY ("phone_hash")
);
CREATE INDEX "otp_lockouts_locked_until_idx" ON "otp_lockouts"("locked_until");
ALTER TABLE "otp_lockouts" ADD CONSTRAINT "otp_lockouts_counts_check"
  CHECK ("fail_count" >= 0 AND "lock_level" >= 0 AND length("phone_hash") >= 32);

-- تغيير هاتف مزدوج التحقق
CREATE TABLE "phone_change_requests" (
    "id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "old_phone_masked" TEXT NOT NULL,
    "new_phone" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "current_verified_at" TIMESTAMPTZ(6),
    "new_verified_at" TIMESTAMPTZ(6),
    "expires_at" TIMESTAMPTZ(6) NOT NULL,
    "completed_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,
    CONSTRAINT "phone_change_requests_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "phone_change_requests_user_id_status_created_at_idx"
  ON "phone_change_requests"("user_id", "status", "created_at" DESC);
CREATE INDEX "phone_change_requests_new_phone_status_idx"
  ON "phone_change_requests"("new_phone", "status");
-- طلب معلق واحد لكل مستخدم ولكل رقم جديد (يمنع سباق الحجز).
CREATE UNIQUE INDEX "phone_change_requests_pending_user_key"
  ON "phone_change_requests"("user_id") WHERE "status" = 'pending';
CREATE UNIQUE INDEX "phone_change_requests_pending_new_phone_key"
  ON "phone_change_requests"("new_phone") WHERE "status" = 'pending';
ALTER TABLE "phone_change_requests" ADD CONSTRAINT "phone_change_requests_status_check"
  CHECK ("status" IN ('pending', 'completed', 'cancelled', 'expired'));
ALTER TABLE "phone_change_requests" ADD CONSTRAINT "phone_change_requests_phone_check"
  CHECK ("new_phone" ~ '^\+9677[0-9]{8}$' AND "expires_at" > "created_at"
     AND (("status" = 'completed') = ("completed_at" IS NOT NULL)));
ALTER TABLE "phone_change_requests" ADD CONSTRAINT "phone_change_requests_user_id_fkey"
  FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- تصدير بيانات
CREATE TABLE "data_export_requests" (
    "id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "format" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "file_key" TEXT,
    "sha256" TEXT,
    "size_bytes" INTEGER,
    "failure_reason" TEXT,
    "download_count" INTEGER NOT NULL DEFAULT 0,
    "last_download_at" TIMESTAMPTZ(6),
    "expires_at" TIMESTAMPTZ(6) NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,
    CONSTRAINT "data_export_requests_pkey" PRIMARY KEY ("id")
);
CREATE INDEX "data_export_requests_user_id_created_at_idx"
  ON "data_export_requests"("user_id", "created_at" DESC);
CREATE INDEX "data_export_requests_status_expires_at_idx"
  ON "data_export_requests"("status", "expires_at");
ALTER TABLE "data_export_requests" ADD CONSTRAINT "data_export_requests_check"
  CHECK ("format" IN ('json', 'csv')
     AND "status" IN ('pending', 'ready', 'expired', 'failed')
     AND "download_count" >= 0
     AND ("size_bytes" IS NULL OR "size_bytes" >= 0)
     AND ("status" <> 'ready' OR ("file_key" IS NOT NULL AND "sha256" IS NOT NULL
          AND length("sha256") = 64 AND "size_bytes" IS NOT NULL)));
ALTER TABLE "data_export_requests" ADD CONSTRAINT "data_export_requests_user_id_fkey"
  FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- تدقيق أمن حسابات
CREATE TABLE "account_security_audit_log" (
    "id" TEXT NOT NULL,
    "seq" SERIAL NOT NULL,
    "action" TEXT NOT NULL,
    "actor_user_id" TEXT,
    "actor_role" TEXT,
    "target_user_id" TEXT,
    "reason" TEXT,
    "metadata" JSONB NOT NULL DEFAULT '{}',
    "at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "account_security_audit_log_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "account_security_audit_log_seq_key"
  ON "account_security_audit_log"("seq");
CREATE INDEX "account_security_audit_log_target_user_id_at_idx"
  ON "account_security_audit_log"("target_user_id", "at" DESC);
CREATE INDEX "account_security_audit_log_actor_user_id_at_idx"
  ON "account_security_audit_log"("actor_user_id", "at" DESC);
CREATE INDEX "account_security_audit_log_action_at_idx"
  ON "account_security_audit_log"("action", "at" DESC);

-- تنفيذ حذف الحساب يقنّع هاتف لقطة الطلب المحفوظة قانونياً.
ALTER TABLE "orders" DROP CONSTRAINT "orders_phone_yemeni";
ALTER TABLE "orders" ADD CONSTRAINT "orders_phone_yemeni"
  CHECK ("phone" ~ '^\+9677[0-9]{8}$' OR "phone" ~ '^\+9677•+[0-9]{2}$');
ALTER TABLE "orders" DROP CONSTRAINT "orders_snapshot_phone_yemeni";
ALTER TABLE "orders" ADD CONSTRAINT "orders_snapshot_phone_yemeni"
  CHECK ("snapshot_phone" IS NULL
      OR "snapshot_phone" ~ '^\+9677[0-9]{8}$'
      OR "snapshot_phone" ~ '^\+9677•+[0-9]{2}$');

-- أسباب إبطال رمز وصول جديدة مع إبطال عائلات الجلسات.
ALTER TABLE "revoked_access_tokens"
  DROP CONSTRAINT "revoked_access_tokens_reason_check";
ALTER TABLE "revoked_access_tokens"
  ADD CONSTRAINT "revoked_access_tokens_reason_check"
  CHECK ("reason" IN ('logout', 'rotation', 'reuse_detected', 'admin',
      'session_revoked', 'logout_others', 'logout_all', 'phone_changed',
      'account_deactivated', 'account_deletion', 'account_deleted',
      'admin_revoked', 'idle_expired', 'absolute_expired',
      'staff_suspended', 'staff_revoked', 'staff_promoted'));
