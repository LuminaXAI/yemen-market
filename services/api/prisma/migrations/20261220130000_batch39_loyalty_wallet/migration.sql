-- الدفعة 39: ولاء ونقاط ومحفظة مكافآت آمنة.
-- قواعد معطّلة افتراضياً بنطاق تجريبي موسوم، دفتر نقاط إلحاقي
-- لا يُعدَّل، رصيد مشتق من الدفتر، دفعات FIFO بانتهاء، وفصل
-- تجريبي/حقيقي. النقاط ليست مالاً حقيقياً ما دامت معطّلة/تجريبية.

CREATE TABLE "loyalty_rules" (
    "id" TEXT NOT NULL,
    "is_enabled" BOOLEAN NOT NULL DEFAULT false,
    "scope" TEXT NOT NULL DEFAULT 'demo',
    "earn_per_yer" INTEGER NOT NULL DEFAULT 1000,
    "redeem_yer_per_point" INTEGER NOT NULL DEFAULT 10,
    "min_redeem_points" INTEGER NOT NULL DEFAULT 100,
    "redeem_step_points" INTEGER NOT NULL DEFAULT 10,
    "max_redeem_percent" INTEGER NOT NULL DEFAULT 20,
    "max_earn_points_per_order" INTEGER NOT NULL DEFAULT 10000,
    "expiry_days" INTEGER NOT NULL DEFAULT 365,
    "earn_on_cod" BOOLEAN NOT NULL DEFAULT true,
    "earn_on_manual_transfer" BOOLEAN NOT NULL DEFAULT true,
    "version" INTEGER NOT NULL DEFAULT 0,
    "updated_by_user_id" TEXT,
    "updated_reason" TEXT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "loyalty_rules_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "loyalty_rules_scope_valid" CHECK ("scope" IN ('demo', 'real')),
    CONSTRAINT "loyalty_rules_values_valid" CHECK (
        "earn_per_yer" BETWEEN 1 AND 1000000
        AND "redeem_yer_per_point" BETWEEN 1 AND 100000
        AND "min_redeem_points" BETWEEN 1 AND 1000000
        AND "redeem_step_points" BETWEEN 1 AND 100000
        AND "max_redeem_percent" BETWEEN 1 AND 100
        AND "max_earn_points_per_order" BETWEEN 1 AND 1000000
        AND "expiry_days" BETWEEN 1 AND 3650
        AND "version" >= 0)
);

CREATE TABLE "loyalty_accounts" (
    "customer_id" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "loyalty_accounts_pkey" PRIMARY KEY ("customer_id")
);

CREATE TABLE "loyalty_ledger_entries" (
    "id" TEXT NOT NULL,
    "seq" SERIAL NOT NULL,
    "customer_id" TEXT NOT NULL,
    "entry_type" TEXT NOT NULL,
    "points" INTEGER NOT NULL,
    "is_demo" BOOLEAN NOT NULL,
    "order_id" TEXT,
    "order_number" TEXT,
    "refund_id" TEXT,
    "reversal_of_id" TEXT,
    "discount_yer" INTEGER,
    "earn_base_yer" INTEGER,
    "expires_at" TIMESTAMPTZ(6),
    "actor_user_id" TEXT,
    "actor_role" TEXT,
    "reason" TEXT,
    "idempotency_key" TEXT NOT NULL,
    "metadata" JSONB NOT NULL DEFAULT '{}',
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "loyalty_ledger_entries_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "loyalty_ledger_type_valid" CHECK (
        "entry_type" IN ('earn', 'redeem', 'expire', 'reversal', 'admin_adjust')),
    -- إشارة صارمة لكل نوع؛ صفر فقط لكسب غطّاه دين عكس سابق موثق.
    CONSTRAINT "loyalty_ledger_points_shape" CHECK (
        ("entry_type" = 'earn' AND "points" >= 0)
        OR ("entry_type" IN ('redeem', 'expire') AND "points" < 0)
        OR ("entry_type" IN ('reversal', 'admin_adjust') AND "points" <> 0)),
    CONSTRAINT "loyalty_ledger_amounts_valid" CHECK (
        ("discount_yer" IS NULL OR "discount_yer" >= 0)
        AND ("earn_base_yer" IS NULL OR "earn_base_yer" >= 0)
        AND ("entry_type" <> 'redeem' OR "discount_yer" IS NOT NULL)
        AND ("entry_type" <> 'admin_adjust' OR "reason" IS NOT NULL)
        AND ("points" <= 0 OR "expires_at" IS NOT NULL))
);

CREATE UNIQUE INDEX "loyalty_ledger_entries_seq_key"
    ON "loyalty_ledger_entries"("seq");
CREATE UNIQUE INDEX "loyalty_ledger_entries_idempotency_key_key"
    ON "loyalty_ledger_entries"("idempotency_key");
CREATE INDEX "loyalty_ledger_entries_customer_id_is_demo_seq_idx"
    ON "loyalty_ledger_entries"("customer_id", "is_demo", "seq");
CREATE INDEX "loyalty_ledger_entries_customer_id_entry_type_seq_idx"
    ON "loyalty_ledger_entries"("customer_id", "entry_type", "seq");
CREATE INDEX "loyalty_ledger_entries_order_id_seq_idx"
    ON "loyalty_ledger_entries"("order_id", "seq");
CREATE INDEX "loyalty_ledger_entries_expires_at_idx"
    ON "loyalty_ledger_entries"("expires_at");
-- دفعات موجبة منتهية بمتبقٍّ: فحص الانتهاء سريع بلا مسح كامل.
CREATE INDEX "loyalty_ledger_entries_expiry_lots_idx"
    ON "loyalty_ledger_entries"("expires_at", "customer_id")
    WHERE "points" > 0;

CREATE TABLE "loyalty_lot_consumptions" (
    "id" TEXT NOT NULL,
    "seq" SERIAL NOT NULL,
    "entry_id" TEXT NOT NULL,
    "lot_entry_id" TEXT NOT NULL,
    "points" INTEGER NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "loyalty_lot_consumptions_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "loyalty_lot_consumption_points_positive"
        CHECK ("points" > 0 AND "entry_id" <> "lot_entry_id")
);

CREATE UNIQUE INDEX "loyalty_lot_consumptions_seq_key"
    ON "loyalty_lot_consumptions"("seq");
CREATE UNIQUE INDEX "loyalty_lot_consumptions_entry_id_lot_entry_id_key"
    ON "loyalty_lot_consumptions"("entry_id", "lot_entry_id");
CREATE INDEX "loyalty_lot_consumptions_lot_entry_id_idx"
    ON "loyalty_lot_consumptions"("lot_entry_id");

CREATE TABLE "loyalty_audit_log" (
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
    CONSTRAINT "loyalty_audit_log_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "loyalty_audit_entity_valid" CHECK (
        "entity_type" IN ('loyalty_rules', 'loyalty_account', 'loyalty_entry'))
);

CREATE UNIQUE INDEX "loyalty_audit_log_seq_key" ON "loyalty_audit_log"("seq");
CREATE INDEX "loyalty_audit_log_entity_type_entity_id_seq_idx"
    ON "loyalty_audit_log"("entity_type", "entity_id", "seq");
CREATE INDEX "loyalty_audit_log_action_at_idx"
    ON "loyalty_audit_log"("action", "at");

ALTER TABLE "loyalty_accounts" ADD CONSTRAINT "loyalty_accounts_customer_id_fkey"
    FOREIGN KEY ("customer_id") REFERENCES "users"("id")
    ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "loyalty_ledger_entries" ADD CONSTRAINT "loyalty_ledger_entries_customer_id_fkey"
    FOREIGN KEY ("customer_id") REFERENCES "users"("id")
    ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "loyalty_ledger_entries" ADD CONSTRAINT "loyalty_ledger_entries_order_id_fkey"
    FOREIGN KEY ("order_id") REFERENCES "orders"("id")
    ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "loyalty_ledger_entries" ADD CONSTRAINT "loyalty_ledger_entries_reversal_of_id_fkey"
    FOREIGN KEY ("reversal_of_id") REFERENCES "loyalty_ledger_entries"("id")
    ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "loyalty_lot_consumptions" ADD CONSTRAINT "loyalty_lot_consumptions_entry_id_fkey"
    FOREIGN KEY ("entry_id") REFERENCES "loyalty_ledger_entries"("id")
    ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "loyalty_lot_consumptions" ADD CONSTRAINT "loyalty_lot_consumptions_lot_entry_id_fkey"
    FOREIGN KEY ("lot_entry_id") REFERENCES "loyalty_ledger_entries"("id")
    ON DELETE RESTRICT ON UPDATE CASCADE;

-- لقطة ولاء في الطلب وهوية إجمالي تشمل خصم النقاط صراحة.
ALTER TABLE "orders"
    ADD COLUMN "loyalty_points_redeemed" INTEGER NOT NULL DEFAULT 0,
    ADD COLUMN "loyalty_discount_yer" INTEGER NOT NULL DEFAULT 0,
    ADD COLUMN "loyalty_scope" TEXT,
    ADD COLUMN "loyalty_is_demo" BOOLEAN,
    ADD COLUMN "loyalty_earn_per_yer" INTEGER,
    ADD COLUMN "loyalty_redeem_yer_per_point" INTEGER,
    ADD COLUMN "loyalty_expiry_days" INTEGER,
    ADD COLUMN "loyalty_max_earn_points" INTEGER,
    ADD COLUMN "loyalty_rules_version" INTEGER,
    ADD COLUMN "loyalty_earn_on_cod" BOOLEAN,
    ADD COLUMN "loyalty_earn_on_manual_transfer" BOOLEAN;

ALTER TABLE "orders" DROP CONSTRAINT "orders_total_identity";
ALTER TABLE "orders"
    ADD CONSTRAINT "orders_total_identity" CHECK (
        "total_yer" = "subtotal_yer" - "discount_yer"
            - "loyalty_discount_yer" + "delivery_fee_yer"),
    ADD CONSTRAINT "orders_loyalty_shape" CHECK (
        "loyalty_points_redeemed" >= 0
        AND "loyalty_discount_yer" >= 0
        AND "discount_yer" + "loyalty_discount_yer" <= "subtotal_yer"
        AND ("loyalty_scope" IS NULL OR "loyalty_scope" IN ('demo', 'real'))
        AND ("loyalty_discount_yer" = 0 OR "loyalty_points_redeemed" > 0)
        AND ("loyalty_earn_per_yer" IS NULL OR "loyalty_earn_per_yer" > 0)
        AND ("loyalty_redeem_yer_per_point" IS NULL
            OR "loyalty_redeem_yer_per_point" > 0)
        AND ("loyalty_expiry_days" IS NULL OR "loyalty_expiry_days" > 0)
        AND ("loyalty_max_earn_points" IS NULL
            OR "loyalty_max_earn_points" > 0));

-- كلفة خصم النقاط على المنصة في الدفتر المالي (لا تنقص مستحق بائع).
ALTER TABLE "financial_ledger_entries"
  DROP CONSTRAINT "financial_ledger_entry_type_valid",
  DROP CONSTRAINT "financial_ledger_amount_shape",
  DROP CONSTRAINT "financial_ledger_source_shape";
ALTER TABLE "financial_ledger_entries"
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
      'return_pickup_fee_refund_deduction')),
  ADD CONSTRAINT "financial_ledger_amount_shape"
  CHECK (
    ("entry_type" IN ('cod_collection', 'seller_gross_sale',
        'seller_net_payable', 'customer_refund_due',
        'manual_transfer_received', 'seller_debit_due',
        'return_pickup_fee_cash_collected')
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
        'return_pickup_fee_refund_deduction')
      AND "amount_yer" < 0 AND "reversal_of_id" IS NULL)
    OR ("entry_type" IN ('manual_transfer_refund_paid', 'customer_refund_paid',
        'seller_payout_paid', 'seller_debit_repaid')
      AND "amount_yer" < 0 AND "reversal_of_id" IS NOT NULL)
    OR ("entry_type" = 'reversal' AND "amount_yer" <> 0
      AND "reversal_of_id" IS NOT NULL)
  ),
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
    AND ("entry_type" NOT IN ('manual_transfer_received',
        'manual_transfer_refund_paid')
      OR ("order_id" IS NOT NULL AND "customer_id" IS NOT NULL
        AND "payment_id" IS NOT NULL))
    AND ("entry_type" <> 'customer_refund_paid'
      OR ("order_id" IS NOT NULL AND "customer_id" IS NOT NULL
        AND "refund_id" IS NOT NULL))
    AND ("entry_type" NOT IN ('seller_payout_paid', 'seller_debit_repaid')
      OR ("seller_id" IS NOT NULL AND "seller_payable_id" IS NOT NULL
        AND "order_id" IS NOT NULL))
    AND ("entry_type" <> 'seller_debit_due'
      OR ("seller_id" IS NOT NULL AND "order_id" IS NOT NULL))
    AND ("entry_type" <> 'seller_payout_paid'
      OR "seller_settlement_id" IS NOT NULL)
    AND ("entry_type" <> 'delivery_fee_seller_charge'
      OR ("seller_id" IS NOT NULL AND "seller_payable_id" IS NOT NULL
        AND "order_id" IS NOT NULL AND "refund_id" IS NOT NULL))
    AND ("entry_type" <> 'delivery_fee_platform_cost'
      OR ("order_id" IS NOT NULL AND "refund_id" IS NOT NULL))
    AND ("entry_type" NOT IN ('platform_coupon_discount',
        'platform_coupon_delivery_cost', 'platform_loyalty_discount')
      OR "order_id" IS NOT NULL)
    AND ("entry_type" <> 'coupon_delivery_fee_seller_charge'
      OR ("seller_id" IS NOT NULL AND "order_id" IS NOT NULL))
    AND ("entry_type" NOT IN ('return_pickup_fee_cash_collected',
        'return_pickup_fee_cash_remitted',
        'return_pickup_fee_seller_charge',
        'return_pickup_fee_platform_cost',
        'return_pickup_fee_refund_deduction')
      OR ("order_id" IS NOT NULL AND "return_id" IS NOT NULL))
    AND ("entry_type" <> 'return_pickup_fee_seller_charge'
      OR ("seller_id" IS NOT NULL AND "seller_payable_id" IS NOT NULL))
    AND ("entry_type" <> 'return_pickup_fee_refund_deduction'
      OR "refund_id" IS NOT NULL)
  );
