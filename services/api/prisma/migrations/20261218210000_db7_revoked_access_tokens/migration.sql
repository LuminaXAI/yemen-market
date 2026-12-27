-- DB-7: إبطال دائم لرمز الوصول في PostgreSQL بديلاً عن مجموعة
-- الإبطال الذاكرية في واجهات BFF الثلاث. صف لكل jti مبطل حتى
-- انتهاء عمر الرمز، ثم يُنظَّف.
CREATE TABLE "revoked_access_tokens" (
    "jti" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "reason" TEXT NOT NULL,
    "expires_at" TIMESTAMPTZ(6) NOT NULL,
    "revoked_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "revoked_access_tokens_pkey" PRIMARY KEY ("jti"),
    CONSTRAINT "revoked_access_tokens_reason_check"
        CHECK ("reason" IN ('logout', 'rotation', 'reuse_detected', 'admin')),
    CONSTRAINT "revoked_access_tokens_jti_check"
        CHECK (char_length("jti") BETWEEN 8 AND 128)
);

CREATE INDEX "revoked_access_tokens_user_id_expires_at_idx"
    ON "revoked_access_tokens"("user_id", "expires_at");
CREATE INDEX "revoked_access_tokens_expires_at_idx"
    ON "revoked_access_tokens"("expires_at");

ALTER TABLE "revoked_access_tokens"
    ADD CONSTRAINT "revoked_access_tokens_user_id_fkey"
    FOREIGN KEY ("user_id") REFERENCES "users"("id")
    ON DELETE CASCADE ON UPDATE CASCADE;
