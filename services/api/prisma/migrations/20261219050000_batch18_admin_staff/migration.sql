-- الدفعة 18: صلاحيات إدارة فرعية وموظفون وتدقيق.
-- الإدارة القائمة تصبح مالكاً نشطاً حتى لا تنكسر الرحلات.
ALTER TABLE "users" ADD COLUMN "admin_role" TEXT;
ALTER TABLE "users" ADD COLUMN "admin_status" TEXT;
UPDATE "users" SET "admin_role" = 'owner', "admin_status" = 'active'
WHERE "role" = 'admin';
ALTER TABLE "users" ADD CONSTRAINT "users_admin_role_check" CHECK (
  ("role" = 'admin' AND "admin_role" IN ('owner','operations','finance','reviewer','support','readonly')
   AND "admin_status" IN ('active','suspended'))
  OR ("role" <> 'admin' AND "admin_role" IS NULL AND "admin_status" IS NULL)
);
CREATE INDEX "users_admin_role_admin_status_idx" ON "users"("admin_role", "admin_status");

CREATE TABLE "admin_invitations" (
    "id" TEXT NOT NULL,
    "phone" TEXT NOT NULL,
    "name_ar" TEXT,
    "staff_role" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "invited_by_user_id" TEXT NOT NULL,
    "accepted_by_user_id" TEXT,
    "reason" TEXT,
    "expires_at" TIMESTAMPTZ(6) NOT NULL,
    "accepted_at" TIMESTAMPTZ(6),
    "revoked_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,
    CONSTRAINT "admin_invitations_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "admin_invitations_role_check" CHECK ("staff_role" IN ('owner','operations','finance','reviewer','support','readonly')),
    CONSTRAINT "admin_invitations_status_check" CHECK ("status" IN ('pending','accepted','revoked','expired'))
);
CREATE UNIQUE INDEX "admin_invitations_pending_phone_key"
  ON "admin_invitations"("phone") WHERE "status" = 'pending';
CREATE INDEX "admin_invitations_phone_status_idx" ON "admin_invitations"("phone", "status");
CREATE INDEX "admin_invitations_status_expires_idx" ON "admin_invitations"("status", "expires_at");
ALTER TABLE "admin_invitations" ADD CONSTRAINT "admin_invitations_invited_by_user_id_fkey"
    FOREIGN KEY ("invited_by_user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE TABLE "admin_staff_audit_log" (
    "id" TEXT NOT NULL,
    "seq" SERIAL NOT NULL,
    "action" TEXT NOT NULL,
    "actor_user_id" TEXT NOT NULL,
    "target_user_id" TEXT,
    "target_phone" TEXT,
    "from_role" TEXT,
    "to_role" TEXT,
    "from_status" TEXT,
    "to_status" TEXT,
    "reason" TEXT,
    "metadata" JSONB NOT NULL DEFAULT '{}',
    "at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "admin_staff_audit_log_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "admin_staff_audit_log_seq_key" ON "admin_staff_audit_log"("seq");
CREATE INDEX "admin_staff_audit_log_action_at_idx" ON "admin_staff_audit_log"("action", "at");
CREATE INDEX "admin_staff_audit_log_actor_at_idx" ON "admin_staff_audit_log"("actor_user_id", "at");
CREATE INDEX "admin_staff_audit_log_target_at_idx" ON "admin_staff_audit_log"("target_user_id", "at");
ALTER TABLE "admin_staff_audit_log" ADD CONSTRAINT "admin_staff_audit_log_actor_user_id_fkey"
    FOREIGN KEY ("actor_user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "admin_staff_audit_log" ADD CONSTRAINT "admin_staff_audit_log_target_user_id_fkey"
    FOREIGN KEY ("target_user_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- إبطال جلسات الموظف عند التعليق/الإلغاء/الترقية أسباب صريحة.
ALTER TABLE "refresh_sessions" DROP CONSTRAINT "refresh_sessions_revoke_check";
ALTER TABLE "refresh_sessions" ADD CONSTRAINT "refresh_sessions_revoke_check"
  CHECK (("revoked_at" IS NULL AND "revoke_reason" IS NULL)
      OR ("revoked_at" IS NOT NULL
          AND "revoke_reason" IN ('rotation', 'logout', 'reuse_detected',
              'staff_suspended', 'staff_revoked', 'staff_promoted')));
