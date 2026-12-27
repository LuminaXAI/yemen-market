-- DB-6 (توسعة بتعليمات صاحب المشروع): مفاتيح عدم تكرار تحصيل/تسوية،
-- قاعدة عمولة صريحة قابلة للضبط (الافتراض المزروع 0 بلا نسبة نهائية)،
-- دفتر مالي موحّد للبائع والسائق والعميل والمنصة بحركات عكسية مرتبطة
-- بالأصل، وTransactional Outbox للإشعارات، وحالة إلغاء شحنة عند إلغاء
-- الطلب قبل الاستلام. لا تعديل صامت لسجل مالي سابق أبداً.

-- AlterTable
ALTER TABLE "cod_collections" ADD COLUMN     "idempotency_key" TEXT;

-- AlterTable
ALTER TABLE "cod_settlements" ADD COLUMN     "idempotency_key" TEXT;

-- CreateTable
CREATE TABLE "commission_rules" (
    "id" TEXT NOT NULL,
    "seq" SERIAL NOT NULL,
    "seller_id" TEXT,
    "percent_bps" INTEGER NOT NULL DEFAULT 0,
    "fixed_yer" INTEGER NOT NULL DEFAULT 0,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "effective_from" TIMESTAMPTZ(6) NOT NULL,
    "effective_until" TIMESTAMPTZ(6),
    "assumption_note" TEXT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "commission_rules_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "financial_ledger_entries" (
    "id" TEXT NOT NULL,
    "seq" SERIAL NOT NULL,
    "entry_type" TEXT NOT NULL,
    "party_type" TEXT NOT NULL,
    "party_id" TEXT NOT NULL,
    "seller_id" TEXT,
    "driver_user_id" TEXT,
    "customer_id" TEXT,
    "order_id" TEXT,
    "shipment_id" TEXT,
    "collection_id" TEXT,
    "settlement_id" TEXT,
    "reversal_of_id" TEXT,
    "amount_yer" INTEGER NOT NULL,
    "currency" CHAR(3) NOT NULL DEFAULT 'YER',
    "idempotency_key" TEXT NOT NULL,
    "metadata" JSONB NOT NULL DEFAULT '{}',
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "financial_ledger_entries_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "outbox_events" (
    "id" TEXT NOT NULL,
    "seq" SERIAL NOT NULL,
    "aggregate_type" TEXT NOT NULL,
    "aggregate_id" TEXT NOT NULL,
    "event_type" TEXT NOT NULL,
    "recipient_user_id" TEXT NOT NULL,
    "recipient_role" TEXT NOT NULL,
    "order_id" TEXT,
    "shipment_id" TEXT,
    "dedupe_key" TEXT NOT NULL,
    "payload" JSONB NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "attempts" INTEGER NOT NULL DEFAULT 0,
    "available_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "locked_at" TIMESTAMPTZ(6),
    "locked_by" TEXT,
    "processed_at" TIMESTAMPTZ(6),
    "last_error" TEXT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "outbox_events_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "commission_rules_seq_key" ON "commission_rules"("seq");

-- CreateIndex
CREATE INDEX "commission_rules_seller_id_is_active_effective_from_idx" ON "commission_rules"("seller_id", "is_active", "effective_from");

-- CreateIndex
CREATE UNIQUE INDEX "financial_ledger_entries_seq_key" ON "financial_ledger_entries"("seq");

-- CreateIndex
CREATE UNIQUE INDEX "financial_ledger_entries_idempotency_key_key" ON "financial_ledger_entries"("idempotency_key");

-- CreateIndex
CREATE INDEX "financial_ledger_entries_party_type_party_id_seq_idx" ON "financial_ledger_entries"("party_type", "party_id", "seq");

-- CreateIndex
CREATE INDEX "financial_ledger_entries_seller_id_entry_type_seq_idx" ON "financial_ledger_entries"("seller_id", "entry_type", "seq");

-- CreateIndex
CREATE INDEX "financial_ledger_entries_driver_user_id_entry_type_seq_idx" ON "financial_ledger_entries"("driver_user_id", "entry_type", "seq");

-- CreateIndex
CREATE INDEX "financial_ledger_entries_customer_id_entry_type_seq_idx" ON "financial_ledger_entries"("customer_id", "entry_type", "seq");

-- CreateIndex
CREATE INDEX "financial_ledger_entries_order_id_seq_idx" ON "financial_ledger_entries"("order_id", "seq");

-- CreateIndex
CREATE INDEX "financial_ledger_entries_shipment_id_seq_idx" ON "financial_ledger_entries"("shipment_id", "seq");

-- CreateIndex
CREATE INDEX "financial_ledger_entries_entry_type_created_at_idx" ON "financial_ledger_entries"("entry_type", "created_at");

-- CreateIndex
CREATE UNIQUE INDEX "outbox_events_seq_key" ON "outbox_events"("seq");

-- CreateIndex
CREATE UNIQUE INDEX "outbox_events_dedupe_key_key" ON "outbox_events"("dedupe_key");

-- CreateIndex
CREATE INDEX "outbox_events_status_available_at_seq_idx" ON "outbox_events"("status", "available_at", "seq");

-- CreateIndex
CREATE INDEX "outbox_events_recipient_user_id_seq_idx" ON "outbox_events"("recipient_user_id", "seq");

-- CreateIndex
CREATE INDEX "outbox_events_aggregate_type_aggregate_id_seq_idx" ON "outbox_events"("aggregate_type", "aggregate_id", "seq");

-- CreateIndex
CREATE INDEX "outbox_events_order_id_idx" ON "outbox_events"("order_id");

-- CreateIndex
CREATE INDEX "outbox_events_shipment_id_idx" ON "outbox_events"("shipment_id");

-- CreateIndex
CREATE UNIQUE INDEX "cod_collections_idempotency_key_key" ON "cod_collections"("idempotency_key");

-- CreateIndex
CREATE UNIQUE INDEX "cod_settlements_idempotency_key_key" ON "cod_settlements"("idempotency_key");

-- AddForeignKey
ALTER TABLE "commission_rules" ADD CONSTRAINT "commission_rules_seller_id_fkey" FOREIGN KEY ("seller_id") REFERENCES "sellers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "financial_ledger_entries" ADD CONSTRAINT "financial_ledger_entries_seller_id_fkey" FOREIGN KEY ("seller_id") REFERENCES "sellers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "financial_ledger_entries" ADD CONSTRAINT "financial_ledger_entries_driver_user_id_fkey" FOREIGN KEY ("driver_user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "financial_ledger_entries" ADD CONSTRAINT "financial_ledger_entries_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "financial_ledger_entries" ADD CONSTRAINT "financial_ledger_entries_order_id_fkey" FOREIGN KEY ("order_id") REFERENCES "orders"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "financial_ledger_entries" ADD CONSTRAINT "financial_ledger_entries_shipment_id_fkey" FOREIGN KEY ("shipment_id") REFERENCES "shipments"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "financial_ledger_entries" ADD CONSTRAINT "financial_ledger_entries_collection_id_fkey" FOREIGN KEY ("collection_id") REFERENCES "cod_collections"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "financial_ledger_entries" ADD CONSTRAINT "financial_ledger_entries_settlement_id_fkey" FOREIGN KEY ("settlement_id") REFERENCES "cod_settlements"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "financial_ledger_entries" ADD CONSTRAINT "financial_ledger_entries_reversal_of_id_fkey" FOREIGN KEY ("reversal_of_id") REFERENCES "financial_ledger_entries"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "outbox_events" ADD CONSTRAINT "outbox_events_recipient_user_id_fkey" FOREIGN KEY ("recipient_user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "outbox_events" ADD CONSTRAINT "outbox_events_order_id_fkey" FOREIGN KEY ("order_id") REFERENCES "orders"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "outbox_events" ADD CONSTRAINT "outbox_events_shipment_id_fkey" FOREIGN KEY ("shipment_id") REFERENCES "shipments"("id") ON DELETE SET NULL ON UPDATE CASCADE;


-- إلغاء الطلب قبل الاستلام يلغي الشحنة النشطة صراحة، فلا تبقى مهمة
-- سائق لطلب ملغي ولا تحجز الشحنة الملغاة إعادة تعيين لاحقة.
DROP INDEX "shipments_one_active_per_order_key";
CREATE UNIQUE INDEX "shipments_one_active_per_order_key"
  ON "shipments" ("order_id")
  WHERE "assignment_status" NOT IN ('rejected', 'cancelled')
    AND "status" NOT IN ('delivered', 'returned', 'cancelled');
ALTER TABLE "shipments"
  DROP CONSTRAINT "shipments_assignment_status_valid",
  DROP CONSTRAINT "shipments_status_valid",
  DROP CONSTRAINT "shipments_assignment_shape";
ALTER TABLE "shipments"
  ADD CONSTRAINT "shipments_assignment_status_valid"
    CHECK ("assignment_status" IN ('pending', 'accepted', 'rejected', 'cancelled')),
  ADD CONSTRAINT "shipments_status_valid"
    CHECK ("status" IN ('assigned', 'picked_up', 'on_the_way', 'arrived',
      'delivered', 'delivery_failed', 'returned', 'cancelled')),
  ADD CONSTRAINT "shipments_assignment_shape"
    CHECK (
      ("assignment_status" = 'pending' AND "status" = 'assigned'
        AND "rejection_reason" IS NULL)
      OR ("assignment_status" = 'accepted'
        AND "status" <> 'cancelled' AND "rejection_reason" IS NULL)
      OR ("assignment_status" = 'rejected' AND "status" = 'assigned'
        AND "rejection_reason" IS NOT NULL
        AND length(btrim("rejection_reason")) >= 3)
      OR ("assignment_status" = 'cancelled' AND "status" = 'cancelled')
    );
ALTER TABLE "shipment_audit_log"
  DROP CONSTRAINT "shipment_audit_log_action_valid",
  DROP CONSTRAINT "shipment_audit_log_statuses_valid",
  DROP CONSTRAINT "shipment_audit_log_shape";
ALTER TABLE "shipment_audit_log"
  ADD CONSTRAINT "shipment_audit_log_action_valid"
    CHECK ("action" IN ('assigned', 'assignment_accepted',
      'assignment_rejected', 'status_changed', 'cod_full', 'cod_partial',
      'cod_refused', 'delivery_otp_failed', 'delivery_otp_regenerated',
      'delivered', 'cod_settled', 'order_cancelled')),
  ADD CONSTRAINT "shipment_audit_log_statuses_valid"
    CHECK (
      "to_status" IN ('assigned', 'picked_up', 'on_the_way', 'arrived',
        'delivered', 'delivery_failed', 'returned', 'cancelled')
      AND ("from_status" IS NULL OR "from_status" IN
        ('assigned', 'picked_up', 'on_the_way', 'arrived', 'delivered',
         'delivery_failed', 'returned', 'cancelled'))
    ),
  ADD CONSTRAINT "shipment_audit_log_shape"
    CHECK (
      ("action" = 'assigned' AND "from_status" IS NULL
        AND "to_status" = 'assigned')
      OR ("action" IN ('assignment_accepted', 'assignment_rejected')
        AND "from_status" = 'assigned' AND "to_status" = 'assigned')
      OR ("action" = 'status_changed' AND "from_status" IS NOT NULL
        AND "from_status" <> "to_status" AND "to_status" <> 'cancelled')
      OR ("action" IN ('cod_full', 'cod_partial', 'cod_refused')
        AND "from_status" = "to_status"
        AND "to_status" IN ('picked_up', 'on_the_way', 'arrived'))
      OR ("action" IN ('delivery_otp_failed', 'delivery_otp_regenerated',
          'cod_settled')
        AND "from_status" IS NOT NULL AND "from_status" = "to_status")
      OR ("action" = 'delivered' AND "from_status" = 'arrived'
        AND "to_status" = 'delivered')
      OR ("action" = 'order_cancelled' AND "from_status" = 'assigned'
        AND "to_status" = 'cancelled')
    );

ALTER TABLE "cod_collections"
  ADD CONSTRAINT "cod_collections_idempotency_key_shape"
    CHECK ("idempotency_key" IS NULL
      OR "idempotency_key" ~ '^[A-Za-z0-9][A-Za-z0-9._:-]{7,127}$');
ALTER TABLE "cod_settlements"
  ADD CONSTRAINT "cod_settlements_idempotency_key_shape"
    CHECK ("idempotency_key" IS NULL
      OR "idempotency_key" ~ '^[A-Za-z0-9][A-Za-z0-9._:-]{7,127}$');

ALTER TABLE "commission_rules"
  ADD CONSTRAINT "commission_rules_percent_bps_range"
    CHECK ("percent_bps" >= 0 AND "percent_bps" <= 10000),
  ADD CONSTRAINT "commission_rules_fixed_nonnegative"
    CHECK ("fixed_yer" >= 0),
  ADD CONSTRAINT "commission_rules_effective_period"
    CHECK ("effective_until" IS NULL
      OR "effective_until" > "effective_from"),
  ADD CONSTRAINT "commission_rules_timestamps_ordered"
    CHECK ("updated_at" >= "created_at");

ALTER TABLE "financial_ledger_entries"
  ADD CONSTRAINT "financial_ledger_entry_type_valid"
    CHECK ("entry_type" IN ('cod_collection', 'cod_settlement',
      'seller_gross_sale', 'platform_commission', 'seller_net_payable',
      'customer_refund_due', 'reversal')),
  ADD CONSTRAINT "financial_ledger_party_valid"
    CHECK (
      ("party_type" = 'seller' AND "seller_id" IS NOT NULL
        AND "party_id" = "seller_id")
      OR ("party_type" = 'driver' AND "driver_user_id" IS NOT NULL
        AND "party_id" = "driver_user_id")
      OR ("party_type" = 'customer' AND "customer_id" IS NOT NULL
        AND "party_id" = "customer_id")
      OR ("party_type" = 'platform' AND "party_id" = 'platform')
    ),
  ADD CONSTRAINT "financial_ledger_amount_shape"
    CHECK (
      ("entry_type" IN ('cod_collection', 'seller_gross_sale',
          'seller_net_payable', 'customer_refund_due')
        AND "amount_yer" > 0 AND "reversal_of_id" IS NULL)
      OR ("entry_type" = 'platform_commission' AND "amount_yer" >= 0
        AND "reversal_of_id" IS NULL)
      OR ("entry_type" = 'cod_settlement' AND "amount_yer" < 0
        AND "reversal_of_id" IS NULL)
      OR ("entry_type" = 'reversal' AND "amount_yer" <> 0
        AND "reversal_of_id" IS NOT NULL)
    ),
  ADD CONSTRAINT "financial_ledger_currency_yer"
    CHECK ("currency" = 'YER'),
  ADD CONSTRAINT "financial_ledger_idempotency_shape"
    CHECK (length(btrim("idempotency_key")) >= 8),
  ADD CONSTRAINT "financial_ledger_metadata_object"
    CHECK (jsonb_typeof("metadata") = 'object'),
  ADD CONSTRAINT "financial_ledger_source_shape"
    CHECK (
      ("entry_type" <> 'cod_collection' OR "collection_id" IS NOT NULL)
      AND ("entry_type" <> 'cod_settlement' OR "settlement_id" IS NOT NULL)
      AND ("entry_type" NOT IN ('seller_gross_sale', 'platform_commission',
          'seller_net_payable')
        OR ("order_id" IS NOT NULL AND "shipment_id" IS NOT NULL
          AND "seller_id" IS NOT NULL))
      AND ("entry_type" <> 'customer_refund_due'
        OR ("order_id" IS NOT NULL AND "customer_id" IS NOT NULL))
    );
-- عكس واحد لكل حركة أصلية وسبب/مفتاح، فلا يُعكس الأصل مرتين صامتاً.
CREATE UNIQUE INDEX "financial_ledger_one_reversal_per_original_key"
  ON "financial_ledger_entries" ("reversal_of_id")
  WHERE "entry_type" = 'reversal';

ALTER TABLE "outbox_events"
  ADD CONSTRAINT "outbox_events_status_valid"
    CHECK ("status" IN ('pending', 'processing', 'processed', 'failed')),
  ADD CONSTRAINT "outbox_events_attempts_nonnegative"
    CHECK ("attempts" >= 0),
  ADD CONSTRAINT "outbox_events_role_valid"
    CHECK ("recipient_role" IN ('customer', 'seller', 'admin', 'driver')),
  ADD CONSTRAINT "outbox_events_payload_object"
    CHECK (jsonb_typeof("payload") = 'object'),
  ADD CONSTRAINT "outbox_events_dedupe_shape"
    CHECK (length(btrim("dedupe_key")) >= 8),
  ADD CONSTRAINT "outbox_events_processed_shape"
    CHECK (
      ("status" = 'processed' AND "processed_at" IS NOT NULL)
      OR ("status" <> 'processed' AND "processed_at" IS NULL)
    ),
  ADD CONSTRAINT "outbox_events_lock_shape"
    CHECK (
      ("status" = 'processing' AND "locked_at" IS NOT NULL
        AND "locked_by" IS NOT NULL)
      OR ("status" <> 'processing')
    ),
  ADD CONSTRAINT "outbox_events_timestamps_ordered"
    CHECK ("updated_at" >= "created_at"
      AND ("processed_at" IS NULL OR "processed_at" >= "created_at"));
