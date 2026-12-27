-- الدفعة 12: تسويات البائعين ومستحقاتهم على PostgreSQL.
-- مستحق بائع لكل طلب مسلّم (COD بعد تحصيل، وتحويل معتمد) بلقطة
-- إجمالي/عمولة/صافي، معلق/متاح/محتجز/مدفوع/معكوس، منفصل عن
-- تحصيل السائق وتسوية نقده. دورة تسوية DRAFT حتى PAID باعتماد
-- إدارة وفصل إعداد/اعتماد/صرف قدر الإمكان، وتسويات جزئية برصيد
-- متبقٍ، وعكس بحركات مرتبطة بالأصل. العمولة الافتراضية 0% افتراض
-- صريح حتى يقرّ صاحب المشروع نسبة؛ لا بيانات صرف حقيقية مزروعة
-- ولا تحويل بنكي آلي: الاعتماد لا يعني تحويلاً تم.

CREATE TABLE "seller_settlements" (
    "id" TEXT NOT NULL,
    "seq" SERIAL NOT NULL,
    "seller_id" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'DRAFT',
    "gross_yer" INTEGER NOT NULL,
    "commission_yer" INTEGER NOT NULL,
    "net_yer" INTEGER NOT NULL,
    "currency" CHAR(3) NOT NULL DEFAULT 'YER',
    "period_from" TIMESTAMPTZ(6),
    "period_to" TIMESTAMPTZ(6),
    "created_by_user_id" TEXT NOT NULL,
    "create_idempotency_key" TEXT,
    "submitted_by_user_id" TEXT,
    "submitted_at" TIMESTAMPTZ(6),
    "approved_by_user_id" TEXT,
    "approved_at" TIMESTAMPTZ(6),
    "approval_note" TEXT,
    "rejected_by_user_id" TEXT,
    "rejected_at" TIMESTAMPTZ(6),
    "rejection_reason" TEXT,
    "processing_by_user_id" TEXT,
    "processing_at" TIMESTAMPTZ(6),
    "paid_by_user_id" TEXT,
    "paid_at" TIMESTAMPTZ(6),
    "payout_reference" TEXT,
    "payout_reason" TEXT,
    "payout_idempotency_key" TEXT,
    "cancelled_by_user_id" TEXT,
    "cancelled_at" TIMESTAMPTZ(6),
    "cancel_reason" TEXT,
    "reversed_by_user_id" TEXT,
    "reversed_at" TIMESTAMPTZ(6),
    "reversal_reason" TEXT,
    "version" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "seller_settlements_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "seller_settlements_status_valid"
      CHECK ("status" IN ('DRAFT', 'PENDING_APPROVAL', 'APPROVED',
        'PROCESSING', 'PAID', 'REJECTED', 'CANCELLED', 'REVERSED')),
    CONSTRAINT "seller_settlements_amounts_shape"
      CHECK ("gross_yer" > 0 AND "commission_yer" >= 0
        AND "commission_yer" <= "gross_yer"
        AND "net_yer" = "gross_yer" - "commission_yer"
        AND "net_yer" > 0 AND "currency" = 'YER'),
    CONSTRAINT "seller_settlements_period_shape"
      CHECK (("period_from" IS NULL AND "period_to" IS NULL)
        OR ("period_from" IS NOT NULL AND "period_to" IS NOT NULL
          AND "period_to" > "period_from")),
    CONSTRAINT "seller_settlements_state_shape"
      CHECK (
        ("status" = 'DRAFT' AND "submitted_at" IS NULL
          AND "approved_at" IS NULL AND "paid_at" IS NULL
          AND "rejected_at" IS NULL AND "cancelled_at" IS NULL
          AND "reversed_at" IS NULL)
        OR ("status" = 'PENDING_APPROVAL' AND "submitted_at" IS NOT NULL
          AND "approved_at" IS NULL AND "paid_at" IS NULL
          AND "rejected_at" IS NULL AND "cancelled_at" IS NULL)
        OR ("status" IN ('APPROVED', 'PROCESSING')
          AND "approved_by_user_id" IS NOT NULL
          AND "approved_at" IS NOT NULL AND "paid_at" IS NULL
          AND "payout_reference" IS NULL
          AND "cancelled_at" IS NULL AND "reversed_at" IS NULL)
        OR ("status" = 'PAID'
          AND "approved_at" IS NOT NULL
          AND "paid_by_user_id" IS NOT NULL AND "paid_at" IS NOT NULL
          AND length(btrim("payout_reference")) >= 3
          AND length(btrim("payout_reason")) >= 3
          AND "cancelled_at" IS NULL AND "reversed_at" IS NULL)
        OR ("status" = 'REJECTED'
          AND "rejected_by_user_id" IS NOT NULL
          AND "rejected_at" IS NOT NULL
          AND length(btrim("rejection_reason")) >= 3
          AND "paid_at" IS NULL)
        OR ("status" = 'CANCELLED'
          AND "cancelled_by_user_id" IS NOT NULL
          AND "cancelled_at" IS NOT NULL
          AND length(btrim("cancel_reason")) >= 3
          AND "paid_at" IS NULL AND "payout_reference" IS NULL)
        OR ("status" = 'REVERSED'
          AND "paid_at" IS NOT NULL
          AND length(btrim("payout_reference")) >= 3
          AND "reversed_by_user_id" IS NOT NULL
          AND "reversed_at" IS NOT NULL
          AND length(btrim("reversal_reason")) >= 3)
      ),
    CONSTRAINT "seller_settlements_version_nonnegative" CHECK ("version" >= 0),
    CONSTRAINT "seller_settlements_timestamps_ordered"
      CHECK ("updated_at" >= "created_at")
);
CREATE UNIQUE INDEX "seller_settlements_seq_key" ON "seller_settlements"("seq");
CREATE UNIQUE INDEX "seller_settlements_create_idempotency_key_key"
  ON "seller_settlements"("create_idempotency_key");
CREATE UNIQUE INDEX "seller_settlements_payout_idempotency_key_key"
  ON "seller_settlements"("payout_idempotency_key");
CREATE INDEX "seller_settlements_seller_id_status_created_at_idx"
  ON "seller_settlements"("seller_id", "status", "created_at" DESC);
CREATE INDEX "seller_settlements_status_created_at_idx"
  ON "seller_settlements"("status", "created_at");

CREATE TABLE "seller_payables" (
    "id" TEXT NOT NULL,
    "seq" SERIAL NOT NULL,
    "seller_id" TEXT NOT NULL,
    "order_id" TEXT NOT NULL,
    "shipment_id" TEXT,
    "payment_method" TEXT NOT NULL,
    "gross_yer" INTEGER NOT NULL,
    "commission_yer" INTEGER NOT NULL,
    "net_yer" INTEGER NOT NULL,
    "paid_yer" INTEGER NOT NULL DEFAULT 0,
    "held_yer" INTEGER NOT NULL DEFAULT 0,
    "currency" CHAR(3) NOT NULL DEFAULT 'YER',
    "commission_rule_id" TEXT,
    "commission_percent_bps" INTEGER NOT NULL DEFAULT 0,
    "commission_fixed_yer" INTEGER NOT NULL DEFAULT 0,
    "status" TEXT NOT NULL DEFAULT 'AVAILABLE',
    "delivered_at" TIMESTAMPTZ(6) NOT NULL,
    "reversed_at" TIMESTAMPTZ(6),
    "reversal_reason" TEXT,
    "version" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "seller_payables_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "seller_payables_status_valid"
      CHECK ("status" IN ('PENDING', 'AVAILABLE', 'HELD', 'PAID', 'REVERSED')),
    CONSTRAINT "seller_payables_method_valid"
      CHECK ("payment_method" IN ('cod', 'manual_transfer')),
    CONSTRAINT "seller_payables_amounts_shape"
      CHECK ("gross_yer" > 0 AND "commission_yer" >= 0
        AND "commission_yer" <= "gross_yer"
        AND "net_yer" = "gross_yer" - "commission_yer"
        AND "paid_yer" >= 0 AND "held_yer" >= 0
        AND "paid_yer" + "held_yer" <= "net_yer"
        AND "currency" = 'YER'
        AND "commission_percent_bps" BETWEEN 0 AND 10000
        AND "commission_fixed_yer" >= 0),
    CONSTRAINT "seller_payables_state_shape"
      CHECK (
        ("status" = 'PENDING' AND "held_yer" = 0 AND "paid_yer" = 0
          AND "reversed_at" IS NULL)
        OR ("status" = 'AVAILABLE' AND "held_yer" = 0
          AND "paid_yer" < "net_yer" AND "reversed_at" IS NULL)
        OR ("status" = 'HELD' AND "held_yer" > 0
          AND "reversed_at" IS NULL)
        OR ("status" = 'PAID' AND "held_yer" = 0
          AND "paid_yer" = "net_yer" AND "reversed_at" IS NULL)
        OR ("status" = 'REVERSED' AND "held_yer" = 0
          AND "reversed_at" IS NOT NULL
          AND length(btrim("reversal_reason")) >= 3)
      ),
    CONSTRAINT "seller_payables_version_nonnegative" CHECK ("version" >= 0),
    CONSTRAINT "seller_payables_timestamps_ordered"
      CHECK ("updated_at" >= "created_at")
);
CREATE UNIQUE INDEX "seller_payables_seq_key" ON "seller_payables"("seq");
CREATE UNIQUE INDEX "seller_payables_order_id_seller_id_key"
  ON "seller_payables"("order_id", "seller_id");
CREATE INDEX "seller_payables_seller_id_status_delivered_at_idx"
  ON "seller_payables"("seller_id", "status", "delivered_at");
CREATE INDEX "seller_payables_status_delivered_at_idx"
  ON "seller_payables"("status", "delivered_at");

CREATE TABLE "seller_settlement_items" (
    "id" TEXT NOT NULL,
    "seq" SERIAL NOT NULL,
    "settlement_id" TEXT NOT NULL,
    "payable_id" TEXT NOT NULL,
    "gross_yer" INTEGER NOT NULL,
    "commission_yer" INTEGER NOT NULL,
    "net_yer" INTEGER NOT NULL,
    "amount_yer" INTEGER NOT NULL,
    "gross_share_yer" INTEGER NOT NULL,
    "commission_share_yer" INTEGER NOT NULL,
    "currency" CHAR(3) NOT NULL DEFAULT 'YER',
    "status" TEXT NOT NULL DEFAULT 'included',
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "seller_settlement_items_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "seller_settlement_items_status_valid"
      CHECK ("status" IN ('included', 'released', 'reversed')),
    CONSTRAINT "seller_settlement_items_amounts_shape"
      CHECK ("gross_yer" > 0 AND "commission_yer" >= 0
        AND "commission_yer" <= "gross_yer"
        AND "net_yer" = "gross_yer" - "commission_yer"
        AND "amount_yer" > 0 AND "amount_yer" <= "net_yer"
        AND "commission_share_yer" >= 0
        AND "gross_share_yer" = "amount_yer" + "commission_share_yer"
        AND "currency" = 'YER')
);
CREATE UNIQUE INDEX "seller_settlement_items_seq_key"
  ON "seller_settlement_items"("seq");
CREATE UNIQUE INDEX "seller_settlement_items_settlement_id_payable_id_key"
  ON "seller_settlement_items"("settlement_id", "payable_id");
CREATE INDEX "seller_settlement_items_payable_id_seq_idx"
  ON "seller_settlement_items"("payable_id", "seq");

CREATE TABLE "seller_finance_audit_log" (
    "id" TEXT NOT NULL,
    "seq" SERIAL NOT NULL,
    "payable_id" TEXT,
    "settlement_id" TEXT,
    "action" TEXT NOT NULL,
    "actor_user_id" TEXT NOT NULL,
    "actor_role" TEXT NOT NULL,
    "from_status" TEXT,
    "to_status" TEXT,
    "reason" TEXT,
    "idempotency_key" TEXT,
    "metadata" JSONB NOT NULL DEFAULT '{}',
    "at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "seller_finance_audit_log_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "seller_finance_audit_log_target_shape"
      CHECK ("payable_id" IS NOT NULL OR "settlement_id" IS NOT NULL)
);
CREATE UNIQUE INDEX "seller_finance_audit_log_seq_key"
  ON "seller_finance_audit_log"("seq");
CREATE UNIQUE INDEX "seller_finance_audit_log_idempotency_key_key"
  ON "seller_finance_audit_log"("idempotency_key");
CREATE INDEX "seller_finance_audit_log_payable_id_seq_idx"
  ON "seller_finance_audit_log"("payable_id", "seq");
CREATE INDEX "seller_finance_audit_log_settlement_id_seq_idx"
  ON "seller_finance_audit_log"("settlement_id", "seq");
CREATE INDEX "seller_finance_audit_log_action_at_idx"
  ON "seller_finance_audit_log"("action", "at");

ALTER TABLE "seller_settlements" ADD CONSTRAINT "seller_settlements_seller_id_fkey"
  FOREIGN KEY ("seller_id") REFERENCES "sellers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "seller_settlements" ADD CONSTRAINT "seller_settlements_created_by_user_id_fkey"
  FOREIGN KEY ("created_by_user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "seller_settlements" ADD CONSTRAINT "seller_settlements_approved_by_user_id_fkey"
  FOREIGN KEY ("approved_by_user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "seller_settlements" ADD CONSTRAINT "seller_settlements_paid_by_user_id_fkey"
  FOREIGN KEY ("paid_by_user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "seller_payables" ADD CONSTRAINT "seller_payables_seller_id_fkey"
  FOREIGN KEY ("seller_id") REFERENCES "sellers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "seller_payables" ADD CONSTRAINT "seller_payables_order_id_fkey"
  FOREIGN KEY ("order_id") REFERENCES "orders"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "seller_payables" ADD CONSTRAINT "seller_payables_shipment_id_fkey"
  FOREIGN KEY ("shipment_id") REFERENCES "shipments"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "seller_settlement_items" ADD CONSTRAINT "seller_settlement_items_settlement_id_fkey"
  FOREIGN KEY ("settlement_id") REFERENCES "seller_settlements"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "seller_settlement_items" ADD CONSTRAINT "seller_settlement_items_payable_id_fkey"
  FOREIGN KEY ("payable_id") REFERENCES "seller_payables"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "seller_finance_audit_log" ADD CONSTRAINT "seller_finance_audit_log_payable_id_fkey"
  FOREIGN KEY ("payable_id") REFERENCES "seller_payables"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "seller_finance_audit_log" ADD CONSTRAINT "seller_finance_audit_log_settlement_id_fkey"
  FOREIGN KEY ("settlement_id") REFERENCES "seller_settlements"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- الدفتر المالي: صرف تسوية بائع ودين بائع عند استرداد بعد صرف
-- وسداده، مرتبطة بالمستحق والتسوية، بلا تعديل أو حذف قيود سابقة؛
-- العكس حركة جديدة مرتبطة بالأصل، ولا رصيد من لا شيء.
ALTER TABLE "financial_ledger_entries" ADD COLUMN "seller_payable_id" TEXT;
ALTER TABLE "financial_ledger_entries" ADD COLUMN "seller_settlement_id" TEXT;
ALTER TABLE "financial_ledger_entries" ADD CONSTRAINT "financial_ledger_entries_seller_payable_id_fkey"
  FOREIGN KEY ("seller_payable_id") REFERENCES "seller_payables"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "financial_ledger_entries" ADD CONSTRAINT "financial_ledger_entries_seller_settlement_id_fkey"
  FOREIGN KEY ("seller_settlement_id") REFERENCES "seller_settlements"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
CREATE INDEX "financial_ledger_entries_seller_payable_id_seq_idx"
  ON "financial_ledger_entries"("seller_payable_id", "seq");
CREATE INDEX "financial_ledger_entries_seller_settlement_id_seq_idx"
  ON "financial_ledger_entries"("seller_settlement_id", "seq");
ALTER TABLE "financial_ledger_entries" DROP CONSTRAINT "financial_ledger_entry_type_valid";
ALTER TABLE "financial_ledger_entries" ADD CONSTRAINT "financial_ledger_entry_type_valid"
  CHECK ("entry_type" IN ('cod_collection', 'cod_settlement',
    'seller_gross_sale', 'platform_commission', 'seller_net_payable',
    'customer_refund_due', 'reversal',
    'manual_transfer_received', 'manual_transfer_refund_paid',
    'seller_payout_paid', 'seller_debit_due', 'seller_debit_repaid'));
ALTER TABLE "financial_ledger_entries" DROP CONSTRAINT "financial_ledger_amount_shape";
ALTER TABLE "financial_ledger_entries" ADD CONSTRAINT "financial_ledger_amount_shape"
  CHECK (
    ("entry_type" IN ('cod_collection', 'seller_gross_sale',
        'seller_net_payable', 'customer_refund_due',
        'manual_transfer_received', 'seller_debit_due')
      AND "amount_yer" > 0 AND "reversal_of_id" IS NULL)
    OR ("entry_type" = 'platform_commission' AND "amount_yer" >= 0
      AND "reversal_of_id" IS NULL)
    OR ("entry_type" = 'cod_settlement' AND "amount_yer" < 0
      AND "reversal_of_id" IS NULL)
    OR ("entry_type" IN ('manual_transfer_refund_paid', 'seller_payout_paid',
        'seller_debit_repaid')
      AND "amount_yer" < 0 AND "reversal_of_id" IS NOT NULL)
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
    AND ("entry_type" NOT IN ('seller_payout_paid', 'seller_debit_due',
        'seller_debit_repaid')
      OR ("seller_id" IS NOT NULL AND "seller_payable_id" IS NOT NULL
        AND "order_id" IS NOT NULL))
    AND ("entry_type" <> 'seller_payout_paid'
      OR "seller_settlement_id" IS NOT NULL)
  );

-- تعبئة رجعية: طلبات مسلّمة قبل الدفعة 12 لها حركات دفتر إجمالي/
-- عمولة/صافي بلا مستحق؛ تُنشأ مستحقاتها من لقطات الدفتر نفسها
-- (لا اختراع مبالغ). COD غير مكتمل التحصيل معلق، والمعكوس معكوس.
INSERT INTO "seller_payables" (
  "id", "seller_id", "order_id", "shipment_id", "payment_method",
  "gross_yer", "commission_yer", "net_yer", "currency",
  "commission_rule_id", "commission_percent_bps", "commission_fixed_yer",
  "status", "delivered_at", "reversed_at", "reversal_reason",
  "created_at", "updated_at")
SELECT
  'spay-backfill-' || md5(g."order_id" || ':' || g."seller_id"),
  g."seller_id", g."order_id", g."shipment_id", o."payment_method",
  g."amount_yer", COALESCE(c."amount_yer", 0),
  g."amount_yer" - COALESCE(c."amount_yer", 0), 'YER',
  c."metadata"->>'commissionRuleId',
  COALESCE((c."metadata"->>'percentBps')::int, 0),
  COALESCE((c."metadata"->>'fixedYer')::int, 0),
  CASE
    WHEN EXISTS (SELECT 1 FROM "financial_ledger_entries" r
      WHERE r."reversal_of_id" = g."id" AND r."entry_type" = 'reversal')
      THEN 'REVERSED'
    WHEN o."payment_method" = 'cod' AND COALESCE((
      SELECT SUM(cc."amount_yer") FROM "cod_collections" cc
      WHERE cc."order_id" = g."order_id"), 0) < o."total_yer"
      THEN 'PENDING'
    ELSE 'AVAILABLE' END,
  g."created_at",
  CASE WHEN EXISTS (SELECT 1 FROM "financial_ledger_entries" r
      WHERE r."reversal_of_id" = g."id" AND r."entry_type" = 'reversal')
    THEN (SELECT MIN(r."created_at") FROM "financial_ledger_entries" r
      WHERE r."reversal_of_id" = g."id" AND r."entry_type" = 'reversal')
    ELSE NULL END,
  CASE WHEN EXISTS (SELECT 1 FROM "financial_ledger_entries" r
      WHERE r."reversal_of_id" = g."id" AND r."entry_type" = 'reversal')
    THEN 'عُكس قبل الدفعة 12 (تعبئة رجعية من الدفتر)' ELSE NULL END,
  g."created_at", g."created_at"
FROM "financial_ledger_entries" g
JOIN "orders" o ON o."id" = g."order_id"
LEFT JOIN "financial_ledger_entries" c
  ON c."order_id" = g."order_id" AND c."seller_id" = g."seller_id"
  AND c."shipment_id" = g."shipment_id"
  AND c."entry_type" = 'platform_commission'
WHERE g."entry_type" = 'seller_gross_sale' AND g."amount_yer" > 0
ON CONFLICT ("order_id", "seller_id") DO NOTHING;

-- تحصيل متبقي COD بعد تسليم بنقص موثق: تدقيق التحصيل يجوز في
-- حالة delivered حتى يكتمل التحصيل ويُفعَّل مستحق البائع المعلق.
ALTER TABLE "shipment_audit_log" DROP CONSTRAINT "shipment_audit_log_shape";
ALTER TABLE "shipment_audit_log" ADD CONSTRAINT "shipment_audit_log_shape"
  CHECK (
    ("action" = 'assigned' AND "from_status" IS NULL
      AND "to_status" = 'assigned')
    OR ("action" IN ('assignment_accepted', 'assignment_rejected')
      AND "from_status" = 'assigned' AND "to_status" = 'assigned')
    OR ("action" = 'status_changed' AND "from_status" IS NOT NULL
      AND "from_status" <> "to_status" AND "to_status" <> 'cancelled')
    OR ("action" IN ('cod_full', 'cod_partial', 'cod_refused')
      AND "from_status" = "to_status"
      AND "to_status" IN ('picked_up', 'on_the_way', 'arrived', 'delivered'))
    OR ("action" IN ('delivery_otp_failed', 'delivery_otp_regenerated',
        'cod_settled')
      AND "from_status" IS NOT NULL AND "from_status" = "to_status")
    OR ("action" = 'delivered' AND "from_status" = 'arrived'
      AND "to_status" = 'delivered')
    OR ("action" = 'order_cancelled' AND "from_status" = 'assigned'
      AND "to_status" = 'cancelled')
  );
