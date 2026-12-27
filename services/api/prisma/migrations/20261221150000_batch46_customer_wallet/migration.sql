-- الدفعة 46: محفظة عميل نقدية داخلية معطّلة افتراضياً بنطاق
-- تجريبي موسوم. قواعد بحدود افتراضية معلنة لا أرقام تجارية،
-- دفتر إلحاقي credit/debit/hold/release/reversal برصيدين
-- مشتقين (متاح/محجوز) مفصولين تجريبي/حقيقي، شحن فقط بتحويل
-- يدوي وإيصال خاص واعتماد إدارة بشري مرة واحدة، حجز عند إنشاء
-- الطلب والتقاط عند التسليم وتحرير عند إلغاء/انتهاء وعكس عند
-- استرداد لا يتجاوز المدفوع من المحفظة. لا بوابة دفع ولا سحب
-- نقدي ولا تحويل بين عملاء ولا أرصدة مزروعة ولا تفعيل من Seed.

ALTER TABLE "orders"
    ADD COLUMN "wallet_paid_yer" INTEGER NOT NULL DEFAULT 0,
    ADD COLUMN "wallet_scope" TEXT,
    ADD COLUMN "wallet_is_demo" BOOLEAN,
    ADD COLUMN "wallet_rules_version" INTEGER,
    ADD CONSTRAINT "orders_wallet_shape" CHECK (
        "wallet_paid_yer" >= 0
        AND "wallet_paid_yer" <= "total_yer"
        AND (("wallet_paid_yer" = 0 AND "wallet_scope" IS NULL
                AND "wallet_is_demo" IS NULL)
            OR ("wallet_paid_yer" > 0
                AND "wallet_scope" IN ('demo', 'real')
                AND "wallet_is_demo" = ("wallet_scope" = 'demo')
                AND "wallet_rules_version" >= 0)));

ALTER TABLE "refunds"
    ADD COLUMN "wallet_amount_yer" INTEGER NOT NULL DEFAULT 0,
    ADD CONSTRAINT "refunds_wallet_shape" CHECK (
        "wallet_amount_yer" >= 0
        AND "wallet_amount_yer" <= "amount_yer");

CREATE TABLE "wallet_rules" (
    "id" TEXT NOT NULL,
    "is_enabled" BOOLEAN NOT NULL DEFAULT false,
    "scope" TEXT NOT NULL DEFAULT 'demo',
    "min_topup_yer" INTEGER NOT NULL DEFAULT 500,
    "max_topup_yer" INTEGER NOT NULL DEFAULT 100000,
    "max_balance_yer" INTEGER NOT NULL DEFAULT 200000,
    "max_spend_per_order_yer" INTEGER NOT NULL DEFAULT 100000,
    "topup_deadline_hours" INTEGER NOT NULL DEFAULT 48,
    "version" INTEGER NOT NULL DEFAULT 0,
    "updated_by_user_id" TEXT,
    "updated_reason" TEXT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "wallet_rules_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "wallet_rules_scope_valid" CHECK ("scope" IN ('demo', 'real')),
    CONSTRAINT "wallet_rules_values_valid" CHECK (
        "min_topup_yer" BETWEEN 1 AND 1000000000
        AND "max_topup_yer" BETWEEN "min_topup_yer" AND 1000000000
        AND "max_balance_yer" BETWEEN "max_topup_yer" AND 1000000000
        AND "max_spend_per_order_yer" BETWEEN 1 AND 1000000000
        AND "topup_deadline_hours" BETWEEN 1 AND 720
        AND "version" >= 0)
);

CREATE TABLE "wallet_accounts" (
    "customer_id" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "wallet_accounts_pkey" PRIMARY KEY ("customer_id")
);

CREATE TABLE "wallet_topup_requests" (
    "id" TEXT NOT NULL,
    "seq" SERIAL NOT NULL,
    "customer_id" TEXT NOT NULL,
    "amount_yer" INTEGER NOT NULL,
    "currency" CHAR(3) NOT NULL DEFAULT 'YER',
    "scope" TEXT NOT NULL,
    "is_demo" BOOLEAN NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'PENDING_RECEIPT',
    "transfer_account_id" TEXT,
    "snapshot_account_code" TEXT NOT NULL,
    "snapshot_provider_name_ar" TEXT NOT NULL,
    "snapshot_provider_name_en" TEXT NOT NULL,
    "snapshot_account_holder_name" TEXT NOT NULL,
    "snapshot_account_number_display" TEXT NOT NULL,
    "snapshot_instructions_ar" TEXT NOT NULL,
    "snapshot_instructions_en" TEXT NOT NULL,
    "snapshot_is_demo" BOOLEAN NOT NULL DEFAULT false,
    "declared_amount_yer" INTEGER,
    "sender_name" TEXT,
    "transfer_reference" TEXT,
    "current_receipt_id" TEXT,
    "submitted_at" TIMESTAMPTZ(6),
    "review_started_by_user_id" TEXT,
    "review_started_at" TIMESTAMPTZ(6),
    "reviewed_by_user_id" TEXT,
    "reviewed_at" TIMESTAMPTZ(6),
    "approval_note" TEXT,
    "rejection_reason" TEXT,
    "expires_at" TIMESTAMPTZ(6) NOT NULL,
    "expired_at" TIMESTAMPTZ(6),
    "create_idempotency_key" TEXT,
    "version" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "wallet_topup_requests_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "wallet_topup_amount_valid" CHECK (
        "amount_yer" > 0 AND "currency" = 'YER'
        AND ("declared_amount_yer" IS NULL OR "declared_amount_yer" > 0)),
    CONSTRAINT "wallet_topup_scope_valid" CHECK (
        "scope" IN ('demo', 'real')
        AND "is_demo" = ("scope" = 'demo')
        AND "snapshot_is_demo" = "is_demo"),
    CONSTRAINT "wallet_topup_status_valid" CHECK (
        "status" IN ('PENDING_RECEIPT', 'RECEIPT_SUBMITTED',
            'UNDER_REVIEW', 'APPROVED', 'REJECTED', 'EXPIRED')),
    CONSTRAINT "wallet_topup_review_shape" CHECK (
        ("status" = 'APPROVED' AND "reviewed_by_user_id" IS NOT NULL
            AND "reviewed_at" IS NOT NULL
            AND "declared_amount_yer" = "amount_yer"
            AND "current_receipt_id" IS NOT NULL)
        OR ("status" = 'REJECTED' AND "rejection_reason" IS NOT NULL)
        OR ("status" = 'EXPIRED' AND "expired_at" IS NOT NULL)
        OR ("status" IN ('PENDING_RECEIPT', 'RECEIPT_SUBMITTED',
            'UNDER_REVIEW')))
);
CREATE UNIQUE INDEX "wallet_topup_requests_seq_key"
    ON "wallet_topup_requests"("seq");
CREATE UNIQUE INDEX "wallet_topup_requests_current_receipt_id_key"
    ON "wallet_topup_requests"("current_receipt_id");
CREATE UNIQUE INDEX "wallet_topup_requests_customer_id_create_idempotency_key_key"
    ON "wallet_topup_requests"("customer_id", "create_idempotency_key");
CREATE INDEX "wallet_topup_requests_customer_id_created_at_idx"
    ON "wallet_topup_requests"("customer_id", "created_at" DESC);
CREATE INDEX "wallet_topup_requests_status_expires_at_idx"
    ON "wallet_topup_requests"("status", "expires_at");
CREATE INDEX "wallet_topup_requests_status_created_at_idx"
    ON "wallet_topup_requests"("status", "created_at");
CREATE INDEX "wallet_topup_requests_is_demo_status_idx"
    ON "wallet_topup_requests"("is_demo", "status");

CREATE TABLE "wallet_topup_receipts" (
    "id" TEXT NOT NULL,
    "seq" SERIAL NOT NULL,
    "topup_id" TEXT NOT NULL,
    "customer_id" TEXT NOT NULL,
    "attempt_number" INTEGER NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'pending_upload',
    "declared_size_bytes" INTEGER NOT NULL,
    "declared_mime_type" TEXT NOT NULL,
    "declared_amount_yer" INTEGER NOT NULL,
    "sender_name" TEXT,
    "transfer_reference" TEXT,
    "storage_key" TEXT,
    "mime_type" TEXT,
    "size_bytes" INTEGER,
    "width" INTEGER,
    "height" INTEGER,
    "original_sha256" TEXT,
    "sha256" TEXT,
    "expires_at" TIMESTAMPTZ(6) NOT NULL,
    "uploaded_at" TIMESTAMPTZ(6),
    "reviewed_by_user_id" TEXT,
    "reviewed_at" TIMESTAMPTZ(6),
    "rejection_reason" TEXT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "wallet_topup_receipts_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "wallet_topup_receipt_status_valid" CHECK (
        "status" IN ('pending_upload', 'uploaded', 'rejected',
            'superseded', 'scan_rejected', 'expired_intent')),
    CONSTRAINT "wallet_topup_receipt_shape" CHECK (
        "attempt_number" >= 1 AND "declared_size_bytes" > 0
        AND "declared_amount_yer" > 0)
);
CREATE UNIQUE INDEX "wallet_topup_receipts_seq_key"
    ON "wallet_topup_receipts"("seq");
CREATE UNIQUE INDEX "wallet_topup_receipts_storage_key_key"
    ON "wallet_topup_receipts"("storage_key");
CREATE UNIQUE INDEX "wallet_topup_receipts_original_sha256_key"
    ON "wallet_topup_receipts"("original_sha256");
CREATE UNIQUE INDEX "wallet_topup_receipts_sha256_key"
    ON "wallet_topup_receipts"("sha256");
CREATE UNIQUE INDEX "wallet_topup_receipts_topup_id_attempt_number_key"
    ON "wallet_topup_receipts"("topup_id", "attempt_number");
CREATE INDEX "wallet_topup_receipts_topup_id_seq_idx"
    ON "wallet_topup_receipts"("topup_id", "seq");
CREATE INDEX "wallet_topup_receipts_customer_id_seq_idx"
    ON "wallet_topup_receipts"("customer_id", "seq");
CREATE INDEX "wallet_topup_receipts_status_expires_at_idx"
    ON "wallet_topup_receipts"("status", "expires_at");
CREATE INDEX "wallet_topup_receipts_transfer_reference_idx"
    ON "wallet_topup_receipts"("transfer_reference");

CREATE TABLE "wallet_ledger_entries" (
    "id" TEXT NOT NULL,
    "seq" SERIAL NOT NULL,
    "customer_id" TEXT NOT NULL,
    "entry_type" TEXT NOT NULL,
    "amount_yer" INTEGER NOT NULL,
    "held_delta_yer" INTEGER NOT NULL DEFAULT 0,
    "is_demo" BOOLEAN NOT NULL,
    "order_id" TEXT,
    "order_number" TEXT,
    "topup_id" TEXT,
    "refund_id" TEXT,
    "reversal_of_id" TEXT,
    "actor_user_id" TEXT,
    "actor_role" TEXT,
    "reason" TEXT,
    "idempotency_key" TEXT NOT NULL,
    "metadata" JSONB NOT NULL DEFAULT '{}',
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "wallet_ledger_entries_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "wallet_ledger_type_valid" CHECK (
        "entry_type" IN ('credit', 'debit', 'hold', 'release', 'reversal')),
    CONSTRAINT "wallet_ledger_amount_shape" CHECK (
        ("entry_type" = 'credit' AND "amount_yer" > 0
            AND "held_delta_yer" = 0)
        OR ("entry_type" = 'debit' AND "amount_yer" < 0
            AND "held_delta_yer" = 0)
        OR ("entry_type" = 'hold' AND "amount_yer" < 0
            AND "held_delta_yer" = -"amount_yer"
            AND "order_id" IS NOT NULL)
        OR ("entry_type" = 'release' AND "amount_yer" > 0
            AND "held_delta_yer" = -"amount_yer"
            AND "order_id" IS NOT NULL)
        OR ("entry_type" = 'reversal' AND "amount_yer" <> 0
            AND "held_delta_yer" = 0
            AND "reversal_of_id" IS NOT NULL))
);
CREATE UNIQUE INDEX "wallet_ledger_entries_seq_key"
    ON "wallet_ledger_entries"("seq");
CREATE UNIQUE INDEX "wallet_ledger_entries_idempotency_key_key"
    ON "wallet_ledger_entries"("idempotency_key");
CREATE INDEX "wallet_ledger_entries_customer_id_is_demo_seq_idx"
    ON "wallet_ledger_entries"("customer_id", "is_demo", "seq");
CREATE INDEX "wallet_ledger_entries_customer_id_entry_type_seq_idx"
    ON "wallet_ledger_entries"("customer_id", "entry_type", "seq");
CREATE INDEX "wallet_ledger_entries_order_id_seq_idx"
    ON "wallet_ledger_entries"("order_id", "seq");
CREATE INDEX "wallet_ledger_entries_topup_id_seq_idx"
    ON "wallet_ledger_entries"("topup_id", "seq");
CREATE INDEX "wallet_ledger_entries_refund_id_seq_idx"
    ON "wallet_ledger_entries"("refund_id", "seq");

CREATE TABLE "wallet_audit_log" (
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
    "idempotency_key" TEXT,
    "at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "wallet_audit_log_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "wallet_audit_entity_valid" CHECK (
        "entity_type" IN ('wallet_rules', 'wallet_topup', 'wallet_account'))
);
CREATE UNIQUE INDEX "wallet_audit_log_seq_key" ON "wallet_audit_log"("seq");
CREATE UNIQUE INDEX "wallet_audit_log_idempotency_key_key"
    ON "wallet_audit_log"("idempotency_key");
CREATE INDEX "wallet_audit_log_entity_type_entity_id_seq_idx"
    ON "wallet_audit_log"("entity_type", "entity_id", "seq");
CREATE INDEX "wallet_audit_log_action_at_idx"
    ON "wallet_audit_log"("action", "at");

ALTER TABLE "wallet_accounts" ADD CONSTRAINT "wallet_accounts_customer_id_fkey"
    FOREIGN KEY ("customer_id") REFERENCES "users"("id")
    ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "wallet_topup_requests" ADD CONSTRAINT "wallet_topup_requests_customer_id_fkey"
    FOREIGN KEY ("customer_id") REFERENCES "users"("id")
    ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "wallet_topup_requests" ADD CONSTRAINT "wallet_topup_requests_transfer_account_id_fkey"
    FOREIGN KEY ("transfer_account_id") REFERENCES "manual_transfer_accounts"("id")
    ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "wallet_topup_receipts" ADD CONSTRAINT "wallet_topup_receipts_topup_id_fkey"
    FOREIGN KEY ("topup_id") REFERENCES "wallet_topup_requests"("id")
    ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "wallet_topup_receipts" ADD CONSTRAINT "wallet_topup_receipts_customer_id_fkey"
    FOREIGN KEY ("customer_id") REFERENCES "users"("id")
    ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "wallet_topup_requests" ADD CONSTRAINT "wallet_topup_requests_current_receipt_id_fkey"
    FOREIGN KEY ("current_receipt_id") REFERENCES "wallet_topup_receipts"("id")
    ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "wallet_ledger_entries" ADD CONSTRAINT "wallet_ledger_entries_customer_id_fkey"
    FOREIGN KEY ("customer_id") REFERENCES "users"("id")
    ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "wallet_ledger_entries" ADD CONSTRAINT "wallet_ledger_entries_order_id_fkey"
    FOREIGN KEY ("order_id") REFERENCES "orders"("id")
    ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "wallet_ledger_entries" ADD CONSTRAINT "wallet_ledger_entries_topup_id_fkey"
    FOREIGN KEY ("topup_id") REFERENCES "wallet_topup_requests"("id")
    ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "wallet_ledger_entries" ADD CONSTRAINT "wallet_ledger_entries_refund_id_fkey"
    FOREIGN KEY ("refund_id") REFERENCES "refunds"("id")
    ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "wallet_ledger_entries" ADD CONSTRAINT "wallet_ledger_entries_reversal_of_id_fkey"
    FOREIGN KEY ("reversal_of_id") REFERENCES "wallet_ledger_entries"("id")
    ON DELETE RESTRICT ON UPDATE CASCADE;

-- الدفتر المالي العام: نقد الشحن المعتمد مستلم (+)، والتقاط
-- الإنفاق يحرّر التزام المحفظة (-)، وإعادة الاسترداد للمحفظة
-- تعيد الالتزام (+) بلا نقد خارجي جديد.
ALTER TABLE "financial_ledger_entries"
    DROP CONSTRAINT "financial_ledger_entry_type_valid",
    DROP CONSTRAINT "financial_ledger_amount_shape",
    ADD CONSTRAINT "financial_ledger_entry_type_valid"
    CHECK ("entry_type" IN ('cod_collection', 'cod_settlement',
        'seller_gross_sale', 'platform_commission', 'seller_net_payable',
        'customer_refund_due', 'reversal',
        'manual_transfer_received', 'manual_transfer_refund_paid',
        'customer_refund_paid',
        'seller_payout_paid', 'seller_debit_due', 'seller_debit_repaid',
        'delivery_fee_seller_charge', 'delivery_fee_platform_cost',
        'platform_coupon_discount', 'platform_coupon_delivery_cost',
        'platform_loyalty_discount',
        'coupon_delivery_fee_seller_charge',
        'return_pickup_fee_cash_collected',
        'return_pickup_fee_cash_remitted',
        'return_pickup_fee_seller_charge',
        'return_pickup_fee_platform_cost',
        'return_pickup_fee_refund_deduction',
        'wallet_topup_received', 'wallet_liability_released',
        'wallet_refund_credited')),
    ADD CONSTRAINT "financial_ledger_amount_shape"
    CHECK (
      ("entry_type" IN ('cod_collection', 'seller_gross_sale',
          'seller_net_payable', 'customer_refund_due',
          'manual_transfer_received', 'seller_debit_due',
          'return_pickup_fee_cash_collected', 'wallet_topup_received',
          'wallet_refund_credited')
        AND "amount_yer" > 0 AND "reversal_of_id" IS NULL)
      OR ("entry_type" = 'platform_commission' AND "amount_yer" >= 0
        AND "reversal_of_id" IS NULL)
      OR ("entry_type" IN ('cod_settlement', 'delivery_fee_seller_charge',
          'delivery_fee_platform_cost', 'platform_coupon_discount',
          'platform_coupon_delivery_cost', 'platform_loyalty_discount',
          'coupon_delivery_fee_seller_charge',
          'return_pickup_fee_cash_remitted',
          'return_pickup_fee_seller_charge',
          'return_pickup_fee_platform_cost',
          'return_pickup_fee_refund_deduction',
          'wallet_liability_released')
        AND "amount_yer" < 0 AND "reversal_of_id" IS NULL)
      OR ("entry_type" IN ('manual_transfer_refund_paid', 'customer_refund_paid',
          'seller_payout_paid', 'seller_debit_repaid')
        AND "amount_yer" < 0 AND "reversal_of_id" IS NOT NULL)
      OR ("entry_type" = 'reversal' AND "amount_yer" <> 0
        AND "reversal_of_id" IS NOT NULL)
    );
