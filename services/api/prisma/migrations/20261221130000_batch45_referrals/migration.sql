-- الدفعة 45: برنامج إحالات معطّل افتراضياً بنطاق تجريبي موسوم.
-- قواعد افتراضيات معلنة لا أرقام تجارية مقررة، رمز فريد لكل عميل،
-- نسب مرة واحدة عند تسجيل جديد، استحقاق بعد طلب مؤهل مكتمل
-- فعلياً بلقطة قواعد، دفتر إلحاقي بحالات pending/earned/
-- reversed/expired وعكس بقيود عكسية لا حذف. المكافأة نقاط ولاء
-- داخل النظام فقط: لا نقد ولا صرف ولا تحويل بنكي، ولا إحالات
-- مزروعة في Seed ولا تفعيل حقيقي منه.

CREATE TABLE "referral_rules" (
    "id" TEXT NOT NULL,
    "is_enabled" BOOLEAN NOT NULL DEFAULT false,
    "scope" TEXT NOT NULL DEFAULT 'demo',
    "referrer_reward_points" INTEGER NOT NULL DEFAULT 100,
    "referee_reward_points" INTEGER NOT NULL DEFAULT 50,
    "min_qualifying_order_yer" INTEGER NOT NULL DEFAULT 5000,
    "attribution_expiry_days" INTEGER NOT NULL DEFAULT 90,
    "reward_expiry_days" INTEGER NOT NULL DEFAULT 365,
    "version" INTEGER NOT NULL DEFAULT 0,
    "updated_by_user_id" TEXT,
    "updated_reason" TEXT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "referral_rules_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "referral_rules_scope_valid" CHECK ("scope" IN ('demo', 'real')),
    CONSTRAINT "referral_rules_values_valid" CHECK (
        "referrer_reward_points" BETWEEN 1 AND 1000000
        AND "referee_reward_points" BETWEEN 1 AND 1000000
        AND "min_qualifying_order_yer" BETWEEN 0 AND 1000000000
        AND "attribution_expiry_days" BETWEEN 1 AND 3650
        AND "reward_expiry_days" BETWEEN 1 AND 3650
        AND "version" >= 0)
);

CREATE TABLE "referral_codes" (
    "id" TEXT NOT NULL,
    "customer_id" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'active',
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "revoked_at" TIMESTAMPTZ(6),
    CONSTRAINT "referral_codes_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "referral_codes_status_valid" CHECK (
        "status" IN ('active', 'revoked')),
    CONSTRAINT "referral_codes_shape" CHECK (
        ("status" = 'active' AND "revoked_at" IS NULL)
        OR ("status" = 'revoked' AND "revoked_at" IS NOT NULL))
);
CREATE UNIQUE INDEX "referral_codes_code_key" ON "referral_codes"("code");
-- رمز نشط واحد فقط لكل عميل مهما تزامن التوليد/إعادة التوليد.
CREATE UNIQUE INDEX "referral_codes_one_active_per_customer"
    ON "referral_codes"("customer_id") WHERE "status" = 'active';
CREATE INDEX "referral_codes_customer_id_status_idx"
    ON "referral_codes"("customer_id", "status");

CREATE TABLE "referrals" (
    "id" TEXT NOT NULL,
    "seq" SERIAL NOT NULL,
    "referrer_id" TEXT NOT NULL,
    "referee_id" TEXT NOT NULL,
    "referral_code_id" TEXT NOT NULL,
    "code_snapshot" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "scope" TEXT NOT NULL,
    "is_demo" BOOLEAN NOT NULL,
    "attributed_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expires_at" TIMESTAMPTZ(6) NOT NULL,
    "qualifying_order_id" TEXT,
    "qualifying_order_number" TEXT,
    "earned_at" TIMESTAMPTZ(6),
    "reversed_at" TIMESTAMPTZ(6),
    "reversal_reason" TEXT,
    "snapshot_referrer_points" INTEGER,
    "snapshot_referee_points" INTEGER,
    "snapshot_min_order_yer" INTEGER,
    "snapshot_reward_expiry_days" INTEGER,
    "snapshot_rules_version" INTEGER,
    "risk_signals" JSONB NOT NULL DEFAULT '[]',
    "review_status" TEXT NOT NULL DEFAULT 'none',
    "reviewed_by_user_id" TEXT,
    "reviewed_at" TIMESTAMPTZ(6),
    "review_reason" TEXT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "referrals_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "referrals_no_self" CHECK ("referrer_id" <> "referee_id"),
    CONSTRAINT "referrals_status_valid" CHECK (
        "status" IN ('pending', 'earned', 'reversed', 'expired')),
    CONSTRAINT "referrals_scope_valid" CHECK (
        "scope" IN ('demo', 'real')
        AND "is_demo" = ("scope" = 'demo')),
    CONSTRAINT "referrals_review_valid" CHECK (
        "review_status" IN ('none', 'needs_review', 'reviewed', 'dismissed')),
    CONSTRAINT "referrals_earned_shape" CHECK (
        ("status" IN ('earned', 'reversed')
            AND "qualifying_order_id" IS NOT NULL
            AND "earned_at" IS NOT NULL
            AND "snapshot_referrer_points" > 0
            AND "snapshot_referee_points" > 0
            AND "snapshot_min_order_yer" >= 0)
        OR ("status" IN ('pending', 'expired')
            AND "earned_at" IS NULL)),
    CONSTRAINT "referrals_reversed_shape" CHECK (
        ("status" = 'reversed' AND "reversed_at" IS NOT NULL
            AND "reversal_reason" IS NOT NULL)
        OR ("status" <> 'reversed' AND "reversed_at" IS NULL))
);
CREATE UNIQUE INDEX "referrals_seq_key" ON "referrals"("seq");
-- نسب واحد فقط لكل مُحال، وطلب مؤهل واحد لا يستحق مرتين.
CREATE UNIQUE INDEX "referrals_referee_id_key" ON "referrals"("referee_id");
CREATE UNIQUE INDEX "referrals_qualifying_order_id_key"
    ON "referrals"("qualifying_order_id");
CREATE INDEX "referrals_referrer_id_status_seq_idx"
    ON "referrals"("referrer_id", "status", "seq");
CREATE INDEX "referrals_status_expires_at_idx"
    ON "referrals"("status", "expires_at");
CREATE INDEX "referrals_review_status_seq_idx"
    ON "referrals"("review_status", "seq");
CREATE INDEX "referrals_is_demo_status_idx"
    ON "referrals"("is_demo", "status");

CREATE TABLE "referral_ledger_entries" (
    "id" TEXT NOT NULL,
    "seq" SERIAL NOT NULL,
    "referral_id" TEXT NOT NULL,
    "customer_id" TEXT NOT NULL,
    "party" TEXT NOT NULL,
    "entry_type" TEXT NOT NULL,
    "points" INTEGER NOT NULL DEFAULT 0,
    "credited_points" INTEGER NOT NULL DEFAULT 0,
    "is_demo" BOOLEAN NOT NULL,
    "order_id" TEXT,
    "order_number" TEXT,
    "loyalty_entry_id" TEXT,
    "reversal_of_id" TEXT,
    "actor_user_id" TEXT,
    "actor_role" TEXT,
    "reason" TEXT,
    "idempotency_key" TEXT NOT NULL,
    "metadata" JSONB NOT NULL DEFAULT '{}',
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "referral_ledger_entries_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "referral_ledger_party_valid" CHECK (
        "party" IN ('referrer', 'referee')),
    CONSTRAINT "referral_ledger_type_valid" CHECK (
        "entry_type" IN ('pending', 'earned', 'reversed', 'expired')),
    CONSTRAINT "referral_ledger_points_shape" CHECK (
        ("entry_type" = 'earned' AND "points" > 0
            AND "credited_points" BETWEEN 0 AND "points")
        OR ("entry_type" = 'reversed' AND "points" < 0
            AND "credited_points" BETWEEN "points" AND 0
            AND "reversal_of_id" IS NOT NULL)
        OR ("entry_type" IN ('pending', 'expired') AND "points" = 0
            AND "credited_points" = 0))
);
CREATE UNIQUE INDEX "referral_ledger_entries_seq_key"
    ON "referral_ledger_entries"("seq");
CREATE UNIQUE INDEX "referral_ledger_entries_idempotency_key_key"
    ON "referral_ledger_entries"("idempotency_key");
CREATE INDEX "referral_ledger_entries_referral_id_seq_idx"
    ON "referral_ledger_entries"("referral_id", "seq");
CREATE INDEX "referral_ledger_entries_customer_id_seq_idx"
    ON "referral_ledger_entries"("customer_id", "seq");
CREATE INDEX "referral_ledger_entries_order_id_seq_idx"
    ON "referral_ledger_entries"("order_id", "seq");

CREATE TABLE "referral_audit_log" (
    "id" TEXT NOT NULL,
    "seq" SERIAL NOT NULL,
    "entity_type" TEXT NOT NULL,
    "entity_id" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "actor_user_id" TEXT,
    "actor_role" TEXT,
    "reason" TEXT,
    "before" JSONB,
    "after" JSONB,
    "metadata" JSONB NOT NULL DEFAULT '{}',
    "at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "referral_audit_log_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "referral_audit_entity_valid" CHECK (
        "entity_type" IN ('referral_rules', 'referral', 'referral_code'))
);
CREATE UNIQUE INDEX "referral_audit_log_seq_key" ON "referral_audit_log"("seq");
CREATE INDEX "referral_audit_log_entity_type_entity_id_seq_idx"
    ON "referral_audit_log"("entity_type", "entity_id", "seq");
CREATE INDEX "referral_audit_log_action_at_idx"
    ON "referral_audit_log"("action", "at");

ALTER TABLE "referral_codes" ADD CONSTRAINT "referral_codes_customer_id_fkey"
    FOREIGN KEY ("customer_id") REFERENCES "users"("id")
    ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "referrals" ADD CONSTRAINT "referrals_referrer_id_fkey"
    FOREIGN KEY ("referrer_id") REFERENCES "users"("id")
    ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "referrals" ADD CONSTRAINT "referrals_referee_id_fkey"
    FOREIGN KEY ("referee_id") REFERENCES "users"("id")
    ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "referrals" ADD CONSTRAINT "referrals_referral_code_id_fkey"
    FOREIGN KEY ("referral_code_id") REFERENCES "referral_codes"("id")
    ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "referrals" ADD CONSTRAINT "referrals_qualifying_order_id_fkey"
    FOREIGN KEY ("qualifying_order_id") REFERENCES "orders"("id")
    ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "referral_ledger_entries" ADD CONSTRAINT "referral_ledger_entries_referral_id_fkey"
    FOREIGN KEY ("referral_id") REFERENCES "referrals"("id")
    ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "referral_ledger_entries" ADD CONSTRAINT "referral_ledger_entries_customer_id_fkey"
    FOREIGN KEY ("customer_id") REFERENCES "users"("id")
    ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "referral_ledger_entries" ADD CONSTRAINT "referral_ledger_entries_order_id_fkey"
    FOREIGN KEY ("order_id") REFERENCES "orders"("id")
    ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "referral_ledger_entries" ADD CONSTRAINT "referral_ledger_entries_reversal_of_id_fkey"
    FOREIGN KEY ("reversal_of_id") REFERENCES "referral_ledger_entries"("id")
    ON DELETE RESTRICT ON UPDATE CASCADE;
