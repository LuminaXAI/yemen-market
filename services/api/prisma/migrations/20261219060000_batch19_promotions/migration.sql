-- الدفعة 19: عروض وكوبونات متقدمة (إدارة وبائع) مع تحمّل خصم
-- ولقطة طلب وتوزيع على البائعين وتحرير استخدام عند الإلغاء.
-- FIRST10 القائم يُرحَّل بقيمه نفسها (10% بسقف 5000 وحد 10000 وأول
-- طلب ومرة لكل عميل وتحمّل منصة) ويُوسم تجريبياً صراحة؛ لا عرض
-- حقيقي جديد مزروع، والعمولة تبقى 0% والرسوم تجريبية موسومة.

ALTER TABLE "coupons"
  ADD COLUMN "title_ar" TEXT,
  ADD COLUMN "title_en" TEXT,
  ADD COLUMN "discount_type" TEXT NOT NULL DEFAULT 'percent',
  ADD COLUMN "fixed_discount_yer" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "free_delivery" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "discount_bearer" TEXT NOT NULL DEFAULT 'platform',
  ADD COLUMN "visibility" TEXT NOT NULL DEFAULT 'public',
  ADD COLUMN "target_customer_id" TEXT,
  ADD COLUMN "owner_type" TEXT NOT NULL DEFAULT 'admin',
  ADD COLUMN "owner_seller_id" TEXT,
  ADD COLUMN "scope_seller_id" TEXT,
  ADD COLUMN "scope_category_id" TEXT,
  ADD COLUMN "scope_product_id" TEXT,
  ADD COLUMN "usage_limit_total" INTEGER,
  ADD COLUMN "usage_limit_per_customer" INTEGER,
  ADD COLUMN "is_demo" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "created_by_user_id" TEXT,
  ADD COLUMN "version" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "coupons" ALTER COLUMN "max_discount_yer" DROP NOT NULL;
ALTER TABLE "coupons" ALTER COLUMN "percent_off" SET DEFAULT 0;
ALTER TABLE "coupons" ALTER COLUMN "min_subtotal_yer" SET DEFAULT 0;
ALTER TABLE "coupons" ALTER COLUMN "first_order_only" SET DEFAULT false;

-- ترحيل FIRST10 وأي كوبون قائم: مرة واحدة لكل عميل كما كان،
-- وتحمّل منصة، وFIRST10 تجريبي موسوم بعنوان صريح.
UPDATE "coupons" SET "usage_limit_per_customer" = 1
  WHERE "usage_limit_per_customer" IS NULL;
UPDATE "coupons" SET "is_demo" = true,
  "title_ar" = COALESCE("title_ar", 'كوبون أول طلب (تجريبي)'),
  "title_en" = COALESCE("title_en", 'First-order coupon (demo)')
  WHERE "code" = 'FIRST10';

ALTER TABLE "coupons"
  DROP CONSTRAINT "coupons_percent_range",
  DROP CONSTRAINT "coupons_amounts_nonnegative";
ALTER TABLE "coupons"
  ADD CONSTRAINT "coupons_discount_type_valid"
    CHECK ("discount_type" IN ('percent', 'fixed', 'free_delivery')),
  ADD CONSTRAINT "coupons_percent_range"
    CHECK ("percent_off" >= 0 AND "percent_off" <= 100),
  ADD CONSTRAINT "coupons_benefit_shape"
    CHECK (
      ("discount_type" = 'percent' AND "percent_off" >= 1
        AND "fixed_discount_yer" = 0)
      OR ("discount_type" = 'fixed' AND "fixed_discount_yer" > 0
        AND "percent_off" = 0)
      OR ("discount_type" = 'free_delivery' AND "free_delivery"
        AND "percent_off" = 0 AND "fixed_discount_yer" = 0)
    ),
  ADD CONSTRAINT "coupons_amounts_nonnegative"
    CHECK (("max_discount_yer" IS NULL OR "max_discount_yer" > 0)
      AND "min_subtotal_yer" >= 0 AND "fixed_discount_yer" >= 0),
  ADD CONSTRAINT "coupons_bearer_valid"
    CHECK ("discount_bearer" IN ('platform', 'seller')),
  ADD CONSTRAINT "coupons_visibility_shape"
    CHECK (("visibility" = 'public' AND "target_customer_id" IS NULL)
      OR ("visibility" = 'private' AND "target_customer_id" IS NOT NULL)),
  ADD CONSTRAINT "coupons_owner_shape"
    CHECK (("owner_type" = 'admin' AND "owner_seller_id" IS NULL)
      OR ("owner_type" = 'seller' AND "owner_seller_id" IS NOT NULL)),
  -- البائع لا يتحمل خصماً إلا بقراره في عرضه هو على متجره.
  ADD CONSTRAINT "coupons_seller_bearer_owner"
    CHECK ("discount_bearer" <> 'seller'
      OR ("owner_type" = 'seller' AND "scope_seller_id" = "owner_seller_id")),
  ADD CONSTRAINT "coupons_usage_limits"
    CHECK (("usage_limit_total" IS NULL OR "usage_limit_total" > 0)
      AND ("usage_limit_per_customer" IS NULL
        OR "usage_limit_per_customer" > 0)),
  ADD CONSTRAINT "coupons_version_nonnegative" CHECK ("version" >= 0);
ALTER TABLE "coupons"
  ADD CONSTRAINT "coupons_target_customer_id_fkey"
    FOREIGN KEY ("target_customer_id") REFERENCES "users"("id")
    ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "coupons_owner_seller_id_fkey"
    FOREIGN KEY ("owner_seller_id") REFERENCES "sellers"("id")
    ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "coupons_scope_seller_id_fkey"
    FOREIGN KEY ("scope_seller_id") REFERENCES "sellers"("id")
    ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "coupons_scope_category_id_fkey"
    FOREIGN KEY ("scope_category_id") REFERENCES "categories"("id")
    ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "coupons_scope_product_id_fkey"
    FOREIGN KEY ("scope_product_id") REFERENCES "products"("id")
    ON DELETE RESTRICT ON UPDATE CASCADE;
CREATE INDEX "coupons_owner_type_owner_seller_id_is_active_idx"
  ON "coupons"("owner_type", "owner_seller_id", "is_active");
CREATE INDEX "coupons_visibility_is_active_valid_from_valid_until_idx"
  ON "coupons"("visibility", "is_active", "valid_from", "valid_until");
CREATE INDEX "coupons_target_customer_id_idx"
  ON "coupons"("target_customer_id");

-- الاستخدامات: تحرير مرة واحدة وحدود متعددة لكل عميل.
DROP INDEX "coupon_redemptions_customer_id_coupon_code_key";
ALTER TABLE "coupon_redemptions"
  ADD COLUMN "delivery_discount_yer" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "eligible_subtotal_yer" INTEGER,
  ADD COLUMN "released_at" TIMESTAMPTZ(6),
  ADD COLUMN "release_reason" TEXT;
ALTER TABLE "coupon_redemptions"
  DROP CONSTRAINT "coupon_redemptions_status_valid",
  DROP CONSTRAINT "coupon_redemptions_discount_positive",
  DROP CONSTRAINT "coupon_redemptions_state_shape";
ALTER TABLE "coupon_redemptions"
  ADD CONSTRAINT "coupon_redemptions_status_valid"
    CHECK ("status" IN ('claimed', 'redeemed', 'released')),
  ADD CONSTRAINT "coupon_redemptions_discount_nonnegative"
    CHECK ("discount_yer" >= 0 AND "delivery_discount_yer" >= 0
      AND ("discount_yer" > 0 OR "delivery_discount_yer" >= 0)
      AND ("eligible_subtotal_yer" IS NULL
        OR "eligible_subtotal_yer" >= "discount_yer")),
  ADD CONSTRAINT "coupon_redemptions_state_shape"
    CHECK (
      ("status" = 'claimed' AND "order_id" IS NULL
        AND "order_number" IS NULL AND "redeemed_at" IS NULL
        AND "released_at" IS NULL)
      OR ("status" = 'redeemed' AND "order_id" IS NOT NULL
        AND "order_number" IS NOT NULL AND "redeemed_at" IS NOT NULL
        AND "released_at" IS NULL)
      OR ("status" = 'released' AND "order_id" IS NOT NULL
        AND "order_number" IS NOT NULL AND "redeemed_at" IS NOT NULL
        AND "released_at" IS NOT NULL
        AND length(btrim(COALESCE("release_reason", ''))) >= 3)
    );
CREATE INDEX "coupon_redemptions_customer_id_coupon_code_status_idx"
  ON "coupon_redemptions"("customer_id", "coupon_code", "status");

ALTER TABLE "coupon_audit_log"
  DROP CONSTRAINT "coupon_audit_log_action_valid",
  DROP CONSTRAINT "coupon_audit_log_source_valid";
ALTER TABLE "coupon_audit_log"
  ADD CONSTRAINT "coupon_audit_log_action_valid"
    CHECK ("action" IN ('coupon_applied', 'coupon_rejected',
      'coupon_released')),
  ADD CONSTRAINT "coupon_audit_log_source_valid"
    CHECK ("source" IN ('preview', 'checkout', 'order_cancel',
      'payment_expire'));

CREATE TABLE "coupon_management_audit_log" (
    "id" TEXT NOT NULL,
    "seq" SERIAL NOT NULL,
    "coupon_code" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "actor_user_id" TEXT NOT NULL,
    "actor_role" TEXT NOT NULL,
    "reason" TEXT,
    "before" JSONB,
    "after" JSONB,
    "at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "coupon_management_audit_log_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "coupon_management_audit_action_valid"
      CHECK ("action" IN ('coupon_created', 'coupon_updated',
        'coupon_deactivated', 'coupon_activated'))
);
CREATE UNIQUE INDEX "coupon_management_audit_log_seq_key"
  ON "coupon_management_audit_log"("seq");
CREATE INDEX "coupon_management_audit_log_coupon_code_at_idx"
  ON "coupon_management_audit_log"("coupon_code", "at");
CREATE INDEX "coupon_management_audit_log_actor_user_id_at_idx"
  ON "coupon_management_audit_log"("actor_user_id", "at");
ALTER TABLE "coupon_management_audit_log"
  ADD CONSTRAINT "coupon_management_audit_log_coupon_code_fkey"
    FOREIGN KEY ("coupon_code") REFERENCES "coupons"("code")
    ON DELETE RESTRICT ON UPDATE CASCADE;

-- لقطة كوبون كاملة في الطلب.
ALTER TABLE "orders"
  ADD COLUMN "coupon_title_ar" TEXT,
  ADD COLUMN "coupon_title_en" TEXT,
  ADD COLUMN "coupon_discount_type" TEXT,
  ADD COLUMN "coupon_percent_off" INTEGER,
  ADD COLUMN "coupon_fixed_discount_yer" INTEGER,
  ADD COLUMN "coupon_max_discount_yer" INTEGER,
  ADD COLUMN "coupon_min_subtotal_yer" INTEGER,
  ADD COLUMN "coupon_eligible_subtotal_yer" INTEGER,
  ADD COLUMN "coupon_bearer" TEXT,
  ADD COLUMN "coupon_free_delivery" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "coupon_delivery_discount_yer" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "coupon_scope_seller_id" TEXT,
  ADD COLUMN "coupon_scope_category_id" TEXT,
  ADD COLUMN "coupon_scope_product_id" TEXT,
  ADD COLUMN "coupon_owner_type" TEXT,
  ADD COLUMN "coupon_owner_seller_id" TEXT,
  ADD COLUMN "coupon_first_order_only" BOOLEAN,
  ADD COLUMN "coupon_usage_limit_total" INTEGER,
  ADD COLUMN "coupon_usage_limit_per_customer" INTEGER,
  ADD COLUMN "coupon_is_demo" BOOLEAN,
  ADD COLUMN "coupon_valid_from" TIMESTAMPTZ(6),
  ADD COLUMN "coupon_valid_until" TIMESTAMPTZ(6);
ALTER TABLE "orders" DROP CONSTRAINT "orders_coupon_discount_shape";
ALTER TABLE "orders"
  ADD CONSTRAINT "orders_coupon_discount_shape"
    CHECK ("coupon_code" IS NULL
      OR "discount_yer" > 0 OR "coupon_free_delivery"),
  ADD CONSTRAINT "orders_coupon_snapshot_check"
    CHECK ("coupon_delivery_discount_yer" >= 0
      AND ("coupon_bearer" IS NULL
        OR "coupon_bearer" IN ('platform', 'seller'))
      AND ("coupon_eligible_subtotal_yer" IS NULL
        OR ("coupon_eligible_subtotal_yer" >= "discount_yer"
          AND "coupon_eligible_subtotal_yer" <= "subtotal_yer"))
      AND ("coupon_delivery_discount_yer" = 0 OR "coupon_free_delivery"));

CREATE TABLE "order_coupon_allocations" (
    "id" TEXT NOT NULL,
    "seq" SERIAL NOT NULL,
    "order_id" TEXT NOT NULL,
    "seller_id" TEXT NOT NULL,
    "line_gross_yer" INTEGER NOT NULL,
    "eligible_gross_yer" INTEGER NOT NULL,
    "discount_share_yer" INTEGER NOT NULL DEFAULT 0,
    "delivery_discount_share_yer" INTEGER NOT NULL DEFAULT 0,
    "bearer" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "order_coupon_allocations_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "order_coupon_allocations_amounts_check"
      CHECK ("line_gross_yer" >= 0 AND "eligible_gross_yer" >= 0
        AND "eligible_gross_yer" <= "line_gross_yer"
        AND "discount_share_yer" >= 0
        AND "discount_share_yer" <= "eligible_gross_yer"
        AND "delivery_discount_share_yer" >= 0
        AND "bearer" IN ('platform', 'seller'))
);
CREATE UNIQUE INDEX "order_coupon_allocations_seq_key"
  ON "order_coupon_allocations"("seq");
CREATE UNIQUE INDEX "order_coupon_allocations_order_id_seller_id_key"
  ON "order_coupon_allocations"("order_id", "seller_id");
CREATE INDEX "order_coupon_allocations_seller_id_idx"
  ON "order_coupon_allocations"("seller_id");
ALTER TABLE "order_coupon_allocations"
  ADD CONSTRAINT "order_coupon_allocations_order_id_fkey"
    FOREIGN KEY ("order_id") REFERENCES "orders"("id")
    ON DELETE CASCADE ON UPDATE CASCADE,
  ADD CONSTRAINT "order_coupon_allocations_seller_id_fkey"
    FOREIGN KEY ("seller_id") REFERENCES "sellers"("id")
    ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "seller_payables"
  ADD COLUMN "coupon_discount_yer" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "platform_coupon_discount_yer" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "coupon_delivery_charge_yer" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "seller_payables"
  ADD CONSTRAINT "seller_payables_coupon_amounts_check"
    CHECK ("coupon_discount_yer" >= 0
      AND "platform_coupon_discount_yer" >= 0
      AND "coupon_delivery_charge_yer" >= 0
      AND NOT ("coupon_discount_yer" > 0
        AND "platform_coupon_discount_yer" > 0));

ALTER TABLE "refunds"
  ADD COLUMN "coupon_discount_reversed_yer" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "gross_reversed_yer" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "refunds"
  ADD CONSTRAINT "refunds_coupon_reversal_check"
    CHECK ("coupon_discount_reversed_yer" >= 0
      AND "gross_reversed_yer" >= 0);

-- حركات دفتر جديدة لكلفة خصم المنصة وتوصيل مجاني يتحمله البائع.
ALTER TABLE "financial_ledger_entries"
    DROP CONSTRAINT "financial_ledger_entry_type_valid";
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
        'coupon_delivery_fee_seller_charge'));
ALTER TABLE "financial_ledger_entries"
    DROP CONSTRAINT "financial_ledger_amount_shape";
ALTER TABLE "financial_ledger_entries"
    ADD CONSTRAINT "financial_ledger_amount_shape"
    CHECK (
      ("entry_type" IN ('cod_collection', 'seller_gross_sale',
          'seller_net_payable', 'customer_refund_due',
          'manual_transfer_received', 'seller_debit_due')
        AND "amount_yer" > 0 AND "reversal_of_id" IS NULL)
      OR ("entry_type" = 'platform_commission' AND "amount_yer" >= 0
        AND "reversal_of_id" IS NULL)
      OR ("entry_type" IN ('cod_settlement', 'delivery_fee_seller_charge',
          'delivery_fee_platform_cost', 'platform_coupon_discount',
          'platform_coupon_delivery_cost',
          'coupon_delivery_fee_seller_charge')
        AND "amount_yer" < 0 AND "reversal_of_id" IS NULL)
      OR ("entry_type" IN ('manual_transfer_refund_paid', 'customer_refund_paid',
          'seller_payout_paid', 'seller_debit_repaid')
        AND "amount_yer" < 0 AND "reversal_of_id" IS NOT NULL)
      OR ("entry_type" = 'reversal' AND "amount_yer" <> 0
        AND "reversal_of_id" IS NOT NULL)
    );
ALTER TABLE "financial_ledger_entries"
    DROP CONSTRAINT "financial_ledger_source_shape";
ALTER TABLE "financial_ledger_entries"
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
      -- دين بائع قد يكون بلا مستحق (خصم بائع كامل + توصيل مجاني).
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
          'platform_coupon_delivery_cost')
        OR "order_id" IS NOT NULL)
      AND ("entry_type" <> 'coupon_delivery_fee_seller_charge'
        OR ("seller_id" IS NOT NULL AND "order_id" IS NOT NULL))
    );
