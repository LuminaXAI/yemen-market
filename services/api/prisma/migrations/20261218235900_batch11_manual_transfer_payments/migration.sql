-- الدفعة 11: دفع تحويل يدوي بإيصال واعتماد إدارة بجانب COD.
-- لا حسابات تحويل مزروعة ولا بيانات بنكية افتراضية؛ الإدارة تضيف
-- الحسابات صراحة وبيانات الاختبار موسومة is_demo. لا تحويل بنكي
-- آلي ولا تحقق تلقائي من البنك: الاعتماد مراجعة إدارة موثقة.

ALTER TABLE "orders" DROP CONSTRAINT "orders_payment_method_cod";
ALTER TABLE "orders" ADD CONSTRAINT "orders_payment_method_valid"
  CHECK ("payment_method" IN ('cod', 'manual_transfer'));

CREATE TABLE "manual_transfer_accounts" (
    "id" TEXT NOT NULL,
    "seq" SERIAL NOT NULL,
    "code" TEXT NOT NULL,
    "provider_name_ar" TEXT NOT NULL,
    "provider_name_en" TEXT NOT NULL,
    "account_holder_name" TEXT NOT NULL,
    "account_number_display" TEXT NOT NULL,
    "instructions_ar" TEXT NOT NULL,
    "instructions_en" TEXT NOT NULL,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "is_demo" BOOLEAN NOT NULL DEFAULT false,
    "sort_order" INTEGER NOT NULL DEFAULT 0,
    "created_by_user_id" TEXT NOT NULL,
    "updated_by_user_id" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "manual_transfer_accounts_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "manual_transfer_accounts_code_shape"
      CHECK ("code" ~ '^[a-z0-9][a-z0-9-]{1,63}$'),
    CONSTRAINT "manual_transfer_accounts_text_nonempty"
      CHECK (length(btrim("provider_name_ar")) >= 2
        AND length(btrim("provider_name_en")) >= 2
        AND length(btrim("account_holder_name")) >= 2
        AND length(btrim("account_number_display")) >= 3
        AND length(btrim("instructions_ar")) >= 5
        AND length(btrim("instructions_en")) >= 5),
    CONSTRAINT "manual_transfer_accounts_sort_nonnegative"
      CHECK ("sort_order" >= 0),
    CONSTRAINT "manual_transfer_accounts_timestamps_ordered"
      CHECK ("updated_at" >= "created_at")
);
CREATE UNIQUE INDEX "manual_transfer_accounts_seq_key" ON "manual_transfer_accounts"("seq");
CREATE UNIQUE INDEX "manual_transfer_accounts_code_key" ON "manual_transfer_accounts"("code");
CREATE INDEX "manual_transfer_accounts_is_active_sort_order_seq_idx"
  ON "manual_transfer_accounts"("is_active", "sort_order", "seq");

CREATE TABLE "order_payments" (
    "id" TEXT NOT NULL,
    "seq" SERIAL NOT NULL,
    "order_id" TEXT NOT NULL,
    "customer_id" TEXT NOT NULL,
    "method" TEXT NOT NULL DEFAULT 'manual_transfer',
    "status" TEXT NOT NULL DEFAULT 'PENDING_PAYMENT',
    "amount_yer" INTEGER NOT NULL,
    "currency" CHAR(3) NOT NULL DEFAULT 'YER',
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
    "refund_reason" TEXT,
    "refund_requested_by_user_id" TEXT,
    "refund_due_at" TIMESTAMPTZ(6),
    "refunded_by_user_id" TEXT,
    "refunded_at" TIMESTAMPTZ(6),
    "refund_reference" TEXT,
    "version" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "order_payments_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "order_payments_method_valid"
      CHECK ("method" = 'manual_transfer'),
    CONSTRAINT "order_payments_status_valid"
      CHECK ("status" IN ('PENDING_PAYMENT','RECEIPT_SUBMITTED','UNDER_REVIEW',
        'APPROVED','REJECTED','EXPIRED','REFUND_PENDING','REFUNDED')),
    CONSTRAINT "order_payments_amount_valid"
      CHECK ("amount_yer" > 0 AND "currency" = 'YER'
        AND ("declared_amount_yer" IS NULL OR "declared_amount_yer" > 0)),
    CONSTRAINT "order_payments_version_nonnegative" CHECK ("version" >= 0),
    CONSTRAINT "order_payments_timestamps_ordered"
      CHECK ("updated_at" >= "created_at" AND "expires_at" > "created_at"),
    CONSTRAINT "order_payments_review_shape"
      CHECK (
        ("status" NOT IN ('APPROVED','REJECTED')
          OR ("reviewed_by_user_id" IS NOT NULL AND "reviewed_at" IS NOT NULL))
        AND ("status" <> 'REJECTED'
          OR ("rejection_reason" IS NOT NULL
            AND length(btrim("rejection_reason")) >= 3))
        AND ("status" <> 'UNDER_REVIEW'
          OR ("review_started_by_user_id" IS NOT NULL
            AND "review_started_at" IS NOT NULL
            AND "current_receipt_id" IS NOT NULL))
        AND ("status" NOT IN ('RECEIPT_SUBMITTED','UNDER_REVIEW','APPROVED')
          OR "current_receipt_id" IS NOT NULL)
        AND ("status" <> 'EXPIRED' OR "expired_at" IS NOT NULL)
        AND ("status" NOT IN ('REFUND_PENDING','REFUNDED')
          OR ("refund_reason" IS NOT NULL
            AND length(btrim("refund_reason")) >= 3
            AND "refund_due_at" IS NOT NULL))
        AND ("status" <> 'REFUNDED'
          OR ("refunded_by_user_id" IS NOT NULL AND "refunded_at" IS NOT NULL))
      )
);
CREATE UNIQUE INDEX "order_payments_seq_key" ON "order_payments"("seq");
CREATE UNIQUE INDEX "order_payments_order_id_key" ON "order_payments"("order_id");
CREATE UNIQUE INDEX "order_payments_current_receipt_id_key" ON "order_payments"("current_receipt_id");
CREATE INDEX "order_payments_customer_id_created_at_idx" ON "order_payments"("customer_id", "created_at" DESC);
CREATE INDEX "order_payments_status_expires_at_idx" ON "order_payments"("status", "expires_at");
CREATE INDEX "order_payments_status_created_at_idx" ON "order_payments"("status", "created_at");
ALTER TABLE "order_payments" ADD CONSTRAINT "order_payments_order_id_fkey"
  FOREIGN KEY ("order_id") REFERENCES "orders"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "order_payments" ADD CONSTRAINT "order_payments_customer_id_fkey"
  FOREIGN KEY ("customer_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "order_payments" ADD CONSTRAINT "order_payments_transfer_account_id_fkey"
  FOREIGN KEY ("transfer_account_id") REFERENCES "manual_transfer_accounts"("id") ON DELETE SET NULL ON UPDATE CASCADE;

CREATE TABLE "payment_receipts" (
    "id" TEXT NOT NULL,
    "seq" SERIAL NOT NULL,
    "payment_id" TEXT NOT NULL,
    "order_id" TEXT NOT NULL,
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
    CONSTRAINT "payment_receipts_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "payment_receipts_status_valid"
      CHECK ("status" IN ('pending_upload','uploaded','rejected','superseded',
        'scan_rejected','expired_intent')),
    CONSTRAINT "payment_receipts_attempt_positive" CHECK ("attempt_number" > 0),
    CONSTRAINT "payment_receipts_declared_valid"
      CHECK ("declared_size_bytes" BETWEEN 1 AND 5242880
        AND "declared_mime_type" IN ('image/jpeg','image/png','image/webp')
        AND "declared_amount_yer" > 0),
    CONSTRAINT "payment_receipts_uploaded_shape"
      CHECK (
        ("status" IN ('uploaded','rejected','superseded')
          AND "storage_key" IS NOT NULL AND "mime_type" IS NOT NULL
          AND "size_bytes" BETWEEN 1 AND 5242880
          AND "width" BETWEEN 1 AND 6000 AND "height" BETWEEN 1 AND 6000
          AND "width"::bigint * "height"::bigint <= 25000000
          AND "original_sha256" ~ '^[a-f0-9]{64}$'
          AND "sha256" ~ '^[a-f0-9]{64}$'
          AND "uploaded_at" IS NOT NULL)
        OR ("status" IN ('pending_upload','scan_rejected','expired_intent')
          AND "storage_key" IS NULL AND "uploaded_at" IS NULL)
      ),
    CONSTRAINT "payment_receipts_mime_valid"
      CHECK ("mime_type" IS NULL OR "mime_type" IN ('image/jpeg','image/png','image/webp')),
    CONSTRAINT "payment_receipts_timestamps_ordered"
      CHECK ("updated_at" >= "created_at")
);
CREATE UNIQUE INDEX "payment_receipts_seq_key" ON "payment_receipts"("seq");
CREATE UNIQUE INDEX "payment_receipts_storage_key_key" ON "payment_receipts"("storage_key");
CREATE UNIQUE INDEX "payment_receipts_original_sha256_key" ON "payment_receipts"("original_sha256");
CREATE UNIQUE INDEX "payment_receipts_sha256_key" ON "payment_receipts"("sha256");
CREATE UNIQUE INDEX "payment_receipts_payment_id_attempt_number_key"
  ON "payment_receipts"("payment_id", "attempt_number");
CREATE INDEX "payment_receipts_order_id_seq_idx" ON "payment_receipts"("order_id", "seq");
CREATE INDEX "payment_receipts_customer_id_seq_idx" ON "payment_receipts"("customer_id", "seq");
CREATE INDEX "payment_receipts_status_expires_at_idx" ON "payment_receipts"("status", "expires_at");
CREATE INDEX "payment_receipts_transfer_reference_idx" ON "payment_receipts"("transfer_reference");
ALTER TABLE "payment_receipts" ADD CONSTRAINT "payment_receipts_payment_id_fkey"
  FOREIGN KEY ("payment_id") REFERENCES "order_payments"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "payment_receipts" ADD CONSTRAINT "payment_receipts_order_id_fkey"
  FOREIGN KEY ("order_id") REFERENCES "orders"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "payment_receipts" ADD CONSTRAINT "payment_receipts_customer_id_fkey"
  FOREIGN KEY ("customer_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "order_payments" ADD CONSTRAINT "order_payments_current_receipt_id_fkey"
  FOREIGN KEY ("current_receipt_id") REFERENCES "payment_receipts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE TABLE "payment_audit_log" (
    "id" TEXT NOT NULL,
    "seq" SERIAL NOT NULL,
    "payment_id" TEXT NOT NULL,
    "order_id" TEXT NOT NULL,
    "receipt_id" TEXT,
    "action" TEXT NOT NULL,
    "actor_user_id" TEXT NOT NULL,
    "actor_role" TEXT NOT NULL,
    "from_status" TEXT,
    "to_status" TEXT NOT NULL,
    "reason" TEXT,
    "idempotency_key" TEXT,
    "metadata" JSONB NOT NULL DEFAULT '{}',
    "at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "payment_audit_log_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "payment_audit_log_action_valid"
      CHECK ("action" IN ('created','account_changed','receipt_upload_intent',
        'receipt_submitted','receipt_scan_rejected','review_started','approved',
        'rejected','expired','refund_pending','refunded','order_cancelled')),
    CONSTRAINT "payment_audit_log_status_valid"
      CHECK ("to_status" IN ('PENDING_PAYMENT','RECEIPT_SUBMITTED','UNDER_REVIEW',
          'APPROVED','REJECTED','EXPIRED','REFUND_PENDING','REFUNDED')
        AND ("from_status" IS NULL OR "from_status" IN
          ('PENDING_PAYMENT','RECEIPT_SUBMITTED','UNDER_REVIEW',
           'APPROVED','REJECTED','EXPIRED','REFUND_PENDING','REFUNDED'))),
    CONSTRAINT "payment_audit_log_actor_role_valid"
      CHECK ("actor_role" IN ('customer','seller','admin','driver','system')),
    CONSTRAINT "payment_audit_log_metadata_object"
      CHECK (jsonb_typeof("metadata") = 'object'),
    CONSTRAINT "payment_audit_log_idempotency_shape"
      CHECK ("idempotency_key" IS NULL
        OR "idempotency_key" ~ '^[A-Za-z0-9][A-Za-z0-9._:-]{7,127}$')
);
CREATE UNIQUE INDEX "payment_audit_log_seq_key" ON "payment_audit_log"("seq");
CREATE UNIQUE INDEX "payment_audit_log_idempotency_key_key" ON "payment_audit_log"("idempotency_key");
CREATE INDEX "payment_audit_log_payment_id_seq_idx" ON "payment_audit_log"("payment_id", "seq");
CREATE INDEX "payment_audit_log_order_id_seq_idx" ON "payment_audit_log"("order_id", "seq");
CREATE INDEX "payment_audit_log_action_at_idx" ON "payment_audit_log"("action", "at");
ALTER TABLE "payment_audit_log" ADD CONSTRAINT "payment_audit_log_payment_id_fkey"
  FOREIGN KEY ("payment_id") REFERENCES "order_payments"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "payment_audit_log" ADD CONSTRAINT "payment_audit_log_receipt_id_fkey"
  FOREIGN KEY ("receipt_id") REFERENCES "payment_receipts"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- الدفتر المالي: حركات تحويل يدوي جديدة مرتبطة بالدفع، بلا تعديل
-- أو حذف قيود سابقة؛ الرد عكسية موثقة مرتبطة بالأصل.
ALTER TABLE "financial_ledger_entries" ADD COLUMN "payment_id" TEXT;
ALTER TABLE "financial_ledger_entries" ADD CONSTRAINT "financial_ledger_entries_payment_id_fkey"
  FOREIGN KEY ("payment_id") REFERENCES "order_payments"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
CREATE INDEX "financial_ledger_entries_payment_id_seq_idx"
  ON "financial_ledger_entries"("payment_id", "seq");
ALTER TABLE "financial_ledger_entries" DROP CONSTRAINT "financial_ledger_entry_type_valid";
ALTER TABLE "financial_ledger_entries" ADD CONSTRAINT "financial_ledger_entry_type_valid"
  CHECK ("entry_type" IN ('cod_collection', 'cod_settlement',
    'seller_gross_sale', 'platform_commission', 'seller_net_payable',
    'customer_refund_due', 'reversal',
    'manual_transfer_received', 'manual_transfer_refund_paid'));
ALTER TABLE "financial_ledger_entries" DROP CONSTRAINT "financial_ledger_amount_shape";
ALTER TABLE "financial_ledger_entries" ADD CONSTRAINT "financial_ledger_amount_shape"
  CHECK (
    ("entry_type" IN ('cod_collection', 'seller_gross_sale',
        'seller_net_payable', 'customer_refund_due',
        'manual_transfer_received')
      AND "amount_yer" > 0 AND "reversal_of_id" IS NULL)
    OR ("entry_type" = 'platform_commission' AND "amount_yer" >= 0
      AND "reversal_of_id" IS NULL)
    OR ("entry_type" = 'cod_settlement' AND "amount_yer" < 0
      AND "reversal_of_id" IS NULL)
    OR ("entry_type" = 'manual_transfer_refund_paid' AND "amount_yer" < 0
      AND "reversal_of_id" IS NOT NULL)
    OR ("entry_type" = 'reversal' AND "amount_yer" <> 0
      AND "reversal_of_id" IS NOT NULL)
  );
ALTER TABLE "financial_ledger_entries" DROP CONSTRAINT "financial_ledger_source_shape";
ALTER TABLE "financial_ledger_entries" ADD CONSTRAINT "financial_ledger_source_shape"
  CHECK (
    ("entry_type" <> 'cod_collection' OR "collection_id" IS NOT NULL)
    AND ("entry_type" <> 'cod_settlement' OR "settlement_id" IS NOT NULL)
    AND ("entry_type" NOT IN ('seller_gross_sale', 'platform_commission',
        'seller_net_payable')
      OR ("order_id" IS NOT NULL AND "shipment_id" IS NOT NULL
        AND "seller_id" IS NOT NULL))
    AND ("entry_type" <> 'customer_refund_due'
      OR ("order_id" IS NOT NULL AND "customer_id" IS NOT NULL))
    AND ("entry_type" NOT IN ('manual_transfer_received',
        'manual_transfer_refund_paid')
      OR ("order_id" IS NOT NULL AND "customer_id" IS NOT NULL
        AND "payment_id" IS NOT NULL))
  );

-- فصل COD عن التحويل اليدوي: شحنة مدفوعة مسبقاً مستحق COD فيها صفر
-- وحالتها not_applicable، فلا تحصيل ولا تسوية COD لها.
ALTER TABLE "shipments" DROP CONSTRAINT "shipments_cod_status_consistent";
ALTER TABLE "shipments" ADD CONSTRAINT "shipments_cod_status_consistent"
  CHECK (
    ("cod_settlement_status" = 'not_applicable'
      AND "cod_due_yer" = 0 AND "cod_collected_yer" = 0
      AND "cod_settled_yer" = 0)
    OR ("cod_settlement_status" = 'pending'
      AND "cod_collected_yer" = 0 AND "cod_settled_yer" = 0)
    OR ("cod_settlement_status" = 'partially_collected'
      AND "cod_collected_yer" > 0
      AND "cod_collected_yer" < "cod_due_yer"
      AND "cod_settled_yer" < "cod_collected_yer")
    OR ("cod_settlement_status" = 'collected'
      AND "cod_collected_yer" > 0
      AND "cod_collected_yer" = "cod_due_yer"
      AND "cod_settled_yer" < "cod_collected_yer")
    OR ("cod_settlement_status" = 'refused'
      AND "cod_collected_yer" = 0 AND "cod_settled_yer" = 0
      AND "cod_shortfall_reason" IS NOT NULL
      AND length(btrim("cod_shortfall_reason")) >= 3)
    OR ("cod_settlement_status" = 'settled'
      AND "cod_collected_yer" > 0
      AND "cod_settled_yer" = "cod_collected_yer")
  );
