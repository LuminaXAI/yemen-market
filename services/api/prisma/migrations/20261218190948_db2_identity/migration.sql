-- CreateTable
CREATE TABLE "users" (
    "id" TEXT NOT NULL,
    "phone" TEXT NOT NULL,
    "name_ar" TEXT,
    "role" TEXT NOT NULL,
    "seller_id" TEXT,
    "is_demo" BOOLEAN NOT NULL DEFAULT false,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "users_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "otp_challenges" (
    "id" TEXT NOT NULL,
    "phone" TEXT NOT NULL,
    "code_hash" TEXT NOT NULL,
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "max_attempts" INTEGER NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expires_at" TIMESTAMPTZ(6) NOT NULL,
    "consumed_at" TIMESTAMPTZ(6),

    CONSTRAINT "otp_challenges_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "refresh_sessions" (
    "id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "token_hash" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expires_at" TIMESTAMPTZ(6) NOT NULL,
    "revoked_at" TIMESTAMPTZ(6),
    "revoke_reason" TEXT,

    CONSTRAINT "refresh_sessions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "auth_audit_log" (
    "id" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "phone" TEXT,
    "user_id" TEXT,
    "role" TEXT,
    "at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "auth_audit_log_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "users_phone_key" ON "users"("phone");

-- CreateIndex
CREATE INDEX "users_role_idx" ON "users"("role");

-- CreateIndex
CREATE INDEX "users_seller_id_idx" ON "users"("seller_id");

-- CreateIndex
CREATE INDEX "otp_challenges_phone_created_at_idx" ON "otp_challenges"("phone", "created_at" DESC);

-- CreateIndex
CREATE INDEX "otp_challenges_expires_at_idx" ON "otp_challenges"("expires_at");

-- CreateIndex
CREATE UNIQUE INDEX "refresh_sessions_token_hash_key" ON "refresh_sessions"("token_hash");

-- CreateIndex
CREATE INDEX "refresh_sessions_user_id_revoked_at_expires_at_idx" ON "refresh_sessions"("user_id", "revoked_at", "expires_at");

-- CreateIndex
CREATE INDEX "auth_audit_log_at_idx" ON "auth_audit_log"("at");

-- CreateIndex
CREATE INDEX "auth_audit_log_user_id_at_idx" ON "auth_audit_log"("user_id", "at");

-- CreateIndex
CREATE INDEX "auth_audit_log_phone_at_idx" ON "auth_audit_log"("phone", "at");

-- CreateIndex
CREATE INDEX "auth_audit_log_action_at_idx" ON "auth_audit_log"("action", "at");

-- RenameForeignKey
ALTER TABLE "product_tags" RENAME CONSTRAINT "product_tags_productId_fkey" TO "product_tags_product_id_fkey";

-- AddForeignKey
ALTER TABLE "users" ADD CONSTRAINT "users_seller_id_fkey" FOREIGN KEY ("seller_id") REFERENCES "sellers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "refresh_sessions" ADD CONSTRAINT "refresh_sessions_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "auth_audit_log" ADD CONSTRAINT "auth_audit_log_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- DB-2 قيود فحص الهوية (تطابق عقد API حرفياً)
ALTER TABLE "users" ADD CONSTRAINT "users_role_check"
  CHECK ("role" IN ('customer', 'seller', 'admin', 'driver'));
ALTER TABLE "users" ADD CONSTRAINT "users_phone_format_check"
  CHECK ("phone" ~ '^\+9677[0-9]{8}$');
ALTER TABLE "users" ADD CONSTRAINT "users_seller_link_check"
  CHECK ("seller_id" IS NULL OR "role" = 'seller');
ALTER TABLE "users" ADD CONSTRAINT "users_name_ar_check"
  CHECK ("name_ar" IS NULL OR length(btrim("name_ar")) > 0);

ALTER TABLE "otp_challenges" ADD CONSTRAINT "otp_challenges_phone_format_check"
  CHECK ("phone" ~ '^\+9677[0-9]{8}$');
ALTER TABLE "otp_challenges" ADD CONSTRAINT "otp_challenges_attempts_check"
  CHECK ("max_attempts" > 0 AND "attempts" >= 0 AND "attempts" <= "max_attempts");
ALTER TABLE "otp_challenges" ADD CONSTRAINT "otp_challenges_times_check"
  CHECK ("expires_at" > "created_at"
     AND ("consumed_at" IS NULL OR "consumed_at" >= "created_at"));
ALTER TABLE "otp_challenges" ADD CONSTRAINT "otp_challenges_hash_check"
  CHECK (length("code_hash") >= 32);

ALTER TABLE "refresh_sessions" ADD CONSTRAINT "refresh_sessions_times_check"
  CHECK ("expires_at" > "created_at"
     AND ("revoked_at" IS NULL OR "revoked_at" >= "created_at"));
ALTER TABLE "refresh_sessions" ADD CONSTRAINT "refresh_sessions_revoke_check"
  CHECK (("revoked_at" IS NULL AND "revoke_reason" IS NULL)
      OR ("revoked_at" IS NOT NULL
          AND "revoke_reason" IN ('rotation', 'logout', 'reuse_detected')));
ALTER TABLE "refresh_sessions" ADD CONSTRAINT "refresh_sessions_hash_check"
  CHECK (length("token_hash") >= 32);

ALTER TABLE "auth_audit_log" ADD CONSTRAINT "auth_audit_log_action_check"
  CHECK ("action" IN ('otp_requested', 'otp_verified', 'otp_failed',
    'otp_locked', 'user_registered', 'token_refreshed',
    'refresh_reuse_detected', 'logged_out'));
ALTER TABLE "auth_audit_log" ADD CONSTRAINT "auth_audit_log_role_check"
  CHECK ("role" IS NULL OR "role" IN ('customer', 'seller', 'admin', 'driver'));
ALTER TABLE "auth_audit_log" ADD CONSTRAINT "auth_audit_log_phone_check"
  CHECK ("phone" IS NULL OR "phone" ~ '^\+9677[0-9]{8}$');
