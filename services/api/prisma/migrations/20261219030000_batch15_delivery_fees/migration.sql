-- الدفعة 15: جدول رسوم توصيل تديره الإدارة في PostgreSQL بدل
-- القاعدة التجريبية في الكود: مناطق/نطاقات مسافة تضبطها الإدارة
-- وتربطها بمديريات (لا حساب مسافة من خدمة خرائط خارجية)، قواعد
-- بمحافظة/مديرية/منطقة/بائع/فئة ورسم وحد مجاني قابل للغياب ومدة
-- سريان وحالة وisDemo صريح، تدقيق كامل، لقطة قاعدة وسياسة تحمّل
-- في الطلب، وسياسة من يتحمل الرسم عند الإرجاع. التجريبي المزروع
-- موسوم ولا يُحتسب دليل إطلاق؛ لا رسوم حقيقية مفترضة.
CREATE EXTENSION IF NOT EXISTS "btree_gist";

CREATE TABLE "delivery_zones" (
    "id" TEXT NOT NULL,
    "seq" SERIAL NOT NULL,
    "code" TEXT NOT NULL,
    "name_ar" TEXT NOT NULL,
    "name_en" TEXT NOT NULL,
    "governorate_code" TEXT NOT NULL,
    "min_distance_m" INTEGER,
    "max_distance_m" INTEGER,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "is_demo" BOOLEAN NOT NULL DEFAULT false,
    "note" TEXT,
    "version" INTEGER NOT NULL DEFAULT 0,
    "created_by_user_id" TEXT,
    "updated_by_user_id" TEXT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "delivery_zones_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "delivery_zones_code_check"
        CHECK ("code" ~ '^[a-z][a-z0-9-]{1,63}$'),
    CONSTRAINT "delivery_zones_name_check"
        CHECK (length(btrim("name_ar")) >= 2 AND length(btrim("name_en")) >= 2),
    CONSTRAINT "delivery_zones_distance_check" CHECK (
        ("min_distance_m" IS NULL OR "min_distance_m" >= 0)
        AND ("max_distance_m" IS NULL OR "max_distance_m" > 0)
        AND ("min_distance_m" IS NULL OR "max_distance_m" IS NULL
             OR "min_distance_m" < "max_distance_m")
    ),
    CONSTRAINT "delivery_zones_version_check" CHECK ("version" >= 0)
);
CREATE UNIQUE INDEX "delivery_zones_seq_key" ON "delivery_zones"("seq");
CREATE UNIQUE INDEX "delivery_zones_code_key" ON "delivery_zones"("code");
CREATE INDEX "delivery_zones_governorate_code_is_active_idx"
    ON "delivery_zones"("governorate_code", "is_active");
ALTER TABLE "delivery_zones" ADD CONSTRAINT "delivery_zones_governorate_code_fkey"
    FOREIGN KEY ("governorate_code") REFERENCES "governorates"("code")
    ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE TABLE "delivery_zone_districts" (
    "zone_id" TEXT NOT NULL,
    "governorate_code" TEXT NOT NULL,
    "district_code" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "delivery_zone_districts_pkey"
        PRIMARY KEY ("governorate_code", "district_code")
);
CREATE INDEX "delivery_zone_districts_zone_id_idx"
    ON "delivery_zone_districts"("zone_id");
ALTER TABLE "delivery_zone_districts" ADD CONSTRAINT "delivery_zone_districts_zone_id_fkey"
    FOREIGN KEY ("zone_id") REFERENCES "delivery_zones"("id")
    ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "delivery_zone_districts" ADD CONSTRAINT "delivery_zone_districts_district_fkey"
    FOREIGN KEY ("governorate_code", "district_code")
    REFERENCES "districts"("governorate_code", "code")
    ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE TABLE "delivery_fee_rules" (
    "id" TEXT NOT NULL,
    "seq" SERIAL NOT NULL,
    "governorate_code" TEXT,
    "district_code" TEXT,
    "zone_id" TEXT,
    "seller_id" TEXT,
    "category_id" TEXT,
    "fee_yer" INTEGER NOT NULL,
    "free_threshold_yer" INTEGER,
    "currency" CHAR(3) NOT NULL DEFAULT 'YER',
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "is_demo" BOOLEAN NOT NULL DEFAULT false,
    "effective_from" TIMESTAMPTZ(6) NOT NULL,
    "effective_until" TIMESTAMPTZ(6),
    "note" TEXT,
    "version" INTEGER NOT NULL DEFAULT 0,
    "created_by_user_id" TEXT,
    "updated_by_user_id" TEXT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "delivery_fee_rules_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "delivery_fee_rules_fee_check" CHECK ("fee_yer" >= 0),
    CONSTRAINT "delivery_fee_rules_threshold_check"
        CHECK ("free_threshold_yer" IS NULL OR "free_threshold_yer" > 0),
    CONSTRAINT "delivery_fee_rules_currency_check" CHECK ("currency" = 'YER'),
    CONSTRAINT "delivery_fee_rules_period_check"
        CHECK ("effective_until" IS NULL OR "effective_until" > "effective_from"),
    CONSTRAINT "delivery_fee_rules_district_governorate_check"
        CHECK ("district_code" IS NULL OR "governorate_code" IS NOT NULL),
    CONSTRAINT "delivery_fee_rules_version_check" CHECK ("version" >= 0),
    -- لا قاعدتين نشطتين متداخلتين لنفس النطاق والفترة.
    CONSTRAINT "delivery_fee_rules_no_active_overlap"
        EXCLUDE USING gist (
            (COALESCE("governorate_code", '')) WITH =,
            (COALESCE("district_code", '')) WITH =,
            (COALESCE("zone_id", '')) WITH =,
            (COALESCE("seller_id", '')) WITH =,
            (COALESCE("category_id", '')) WITH =,
            (tstzrange("effective_from",
                       COALESCE("effective_until", 'infinity'::timestamptz),
                       '[)')) WITH &&
        ) WHERE ("is_active")
);
CREATE UNIQUE INDEX "delivery_fee_rules_seq_key" ON "delivery_fee_rules"("seq");
CREATE INDEX "delivery_fee_rules_governorate_district_active_idx"
    ON "delivery_fee_rules"("governorate_code", "district_code", "is_active");
CREATE INDEX "delivery_fee_rules_zone_active_idx"
    ON "delivery_fee_rules"("zone_id", "is_active");
CREATE INDEX "delivery_fee_rules_seller_active_idx"
    ON "delivery_fee_rules"("seller_id", "is_active");
CREATE INDEX "delivery_fee_rules_category_active_idx"
    ON "delivery_fee_rules"("category_id", "is_active");
CREATE INDEX "delivery_fee_rules_active_effective_idx"
    ON "delivery_fee_rules"("is_active", "effective_from");
ALTER TABLE "delivery_fee_rules" ADD CONSTRAINT "delivery_fee_rules_governorate_code_fkey"
    FOREIGN KEY ("governorate_code") REFERENCES "governorates"("code")
    ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "delivery_fee_rules" ADD CONSTRAINT "delivery_fee_rules_district_fkey"
    FOREIGN KEY ("governorate_code", "district_code")
    REFERENCES "districts"("governorate_code", "code")
    ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "delivery_fee_rules" ADD CONSTRAINT "delivery_fee_rules_zone_id_fkey"
    FOREIGN KEY ("zone_id") REFERENCES "delivery_zones"("id")
    ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "delivery_fee_rules" ADD CONSTRAINT "delivery_fee_rules_seller_id_fkey"
    FOREIGN KEY ("seller_id") REFERENCES "sellers"("id")
    ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "delivery_fee_rules" ADD CONSTRAINT "delivery_fee_rules_category_id_fkey"
    FOREIGN KEY ("category_id") REFERENCES "categories"("id")
    ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE TABLE "delivery_fee_audit_log" (
    "id" TEXT NOT NULL,
    "seq" SERIAL NOT NULL,
    "entity_type" TEXT NOT NULL,
    "entity_id" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "actor_user_id" TEXT NOT NULL,
    "actor_role" TEXT NOT NULL,
    "reason" TEXT,
    "before" JSONB,
    "after" JSONB,
    "at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "delivery_fee_audit_log_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "delivery_fee_audit_log_entity_check"
        CHECK ("entity_type" IN ('zone', 'rule', 'return_policy')),
    CONSTRAINT "delivery_fee_audit_log_action_check"
        CHECK ("action" IN ('created', 'updated', 'activated', 'deactivated'))
);
CREATE UNIQUE INDEX "delivery_fee_audit_log_seq_key"
    ON "delivery_fee_audit_log"("seq");
CREATE INDEX "delivery_fee_audit_log_entity_idx"
    ON "delivery_fee_audit_log"("entity_type", "entity_id", "seq");
CREATE INDEX "delivery_fee_audit_log_action_at_idx"
    ON "delivery_fee_audit_log"("action", "at");

CREATE TABLE "delivery_fee_return_policy" (
    "id" TEXT NOT NULL,
    "customer_fault_bearer" TEXT NOT NULL DEFAULT 'customer',
    "seller_fault_bearer" TEXT NOT NULL DEFAULT 'seller',
    "platform_fault_bearer" TEXT NOT NULL DEFAULT 'platform',
    "default_bearer" TEXT NOT NULL DEFAULT 'customer',
    "updated_by_user_id" TEXT,
    "update_reason" TEXT,
    "version" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "delivery_fee_return_policy_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "delivery_fee_return_policy_bearer_check" CHECK (
        "customer_fault_bearer" IN ('customer', 'seller', 'platform')
        AND "seller_fault_bearer" IN ('customer', 'seller', 'platform')
        AND "platform_fault_bearer" IN ('customer', 'seller', 'platform')
        AND "default_bearer" IN ('customer', 'seller', 'platform')
    ),
    CONSTRAINT "delivery_fee_return_policy_version_check" CHECK ("version" >= 0)
);

-- منطقة توصيل مختارة صراحة في عنوان العميل (اختيارية).
ALTER TABLE "customer_addresses"
    ADD COLUMN "delivery_zone_id" TEXT;
CREATE INDEX "customer_addresses_delivery_zone_id_idx"
    ON "customer_addresses"("delivery_zone_id");
ALTER TABLE "customer_addresses" ADD CONSTRAINT "customer_addresses_delivery_zone_id_fkey"
    FOREIGN KEY ("delivery_zone_id") REFERENCES "delivery_zones"("id")
    ON DELETE RESTRICT ON UPDATE CASCADE;

-- لقطة رسم التوصيل وسياسة التحمل في الطلب (فارغة لطلبات ما قبلها).
ALTER TABLE "orders"
    ADD COLUMN "delivery_fee_rule_id" TEXT,
    ADD COLUMN "delivery_fee_base_yer" INTEGER,
    ADD COLUMN "delivery_free_threshold_yer" INTEGER,
    ADD COLUMN "delivery_fee_scope" TEXT,
    ADD COLUMN "delivery_fee_governorate_code" TEXT,
    ADD COLUMN "delivery_fee_district_code" TEXT,
    ADD COLUMN "delivery_fee_zone_id" TEXT,
    ADD COLUMN "delivery_fee_zone_code" TEXT,
    ADD COLUMN "delivery_fee_zone_name_ar" TEXT,
    ADD COLUMN "delivery_fee_seller_id" TEXT,
    ADD COLUMN "delivery_fee_category_id" TEXT,
    ADD COLUMN "delivery_fee_is_demo" BOOLEAN,
    ADD COLUMN "delivery_fee_effective_from" TIMESTAMPTZ(6),
    ADD COLUMN "delivery_fee_effective_until" TIMESTAMPTZ(6),
    ADD COLUMN "delivery_fee_explanation_ar" TEXT,
    ADD COLUMN "delivery_fee_explanation_en" TEXT,
    ADD COLUMN "return_fee_policy_version" INTEGER,
    ADD COLUMN "return_fee_bearer_customer_fault" TEXT,
    ADD COLUMN "return_fee_bearer_seller_fault" TEXT,
    ADD COLUMN "return_fee_bearer_platform_fault" TEXT,
    ADD COLUMN "return_fee_bearer_default" TEXT;
ALTER TABLE "orders" ADD CONSTRAINT "orders_delivery_fee_rule_id_fkey"
    FOREIGN KEY ("delivery_fee_rule_id") REFERENCES "delivery_fee_rules"("id")
    ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "orders" ADD CONSTRAINT "orders_delivery_fee_snapshot_check" CHECK (
    ("delivery_fee_rule_id" IS NULL
        AND "delivery_fee_base_yer" IS NULL
        AND "delivery_fee_scope" IS NULL
        AND "delivery_fee_is_demo" IS NULL)
    OR ("delivery_fee_rule_id" IS NOT NULL
        AND "delivery_fee_base_yer" IS NOT NULL AND "delivery_fee_base_yer" >= 0
        AND "delivery_fee_scope" IS NOT NULL
        AND "delivery_fee_is_demo" IS NOT NULL
        AND ("delivery_free_threshold_yer" IS NULL
             OR "delivery_free_threshold_yer" > 0)
        AND ("delivery_fee_yer" = "delivery_fee_base_yer"
             OR "delivery_fee_yer" = 0))
);
ALTER TABLE "orders" ADD CONSTRAINT "orders_return_fee_bearer_check" CHECK (
    ("return_fee_bearer_customer_fault" IS NULL
        OR "return_fee_bearer_customer_fault" IN ('customer', 'seller', 'platform'))
    AND ("return_fee_bearer_seller_fault" IS NULL
        OR "return_fee_bearer_seller_fault" IN ('customer', 'seller', 'platform'))
    AND ("return_fee_bearer_platform_fault" IS NULL
        OR "return_fee_bearer_platform_fault" IN ('customer', 'seller', 'platform'))
    AND ("return_fee_bearer_default" IS NULL
        OR "return_fee_bearer_default" IN ('customer', 'seller', 'platform'))
);
CREATE INDEX "orders_delivery_fee_rule_id_idx"
    ON "orders"("delivery_fee_rule_id");

-- لقطة تحمّل الرسم في الإرجاع ومكوّنا الاسترداد.
ALTER TABLE "return_requests"
    ADD COLUMN "delivery_fee_bearer" TEXT,
    ADD COLUMN "delivery_fee_charged_yer" INTEGER,
    ADD COLUMN "delivery_fee_policy_version" INTEGER;
ALTER TABLE "return_requests" ADD CONSTRAINT "return_requests_delivery_fee_bearer_check"
    CHECK ("delivery_fee_bearer" IS NULL
        OR "delivery_fee_bearer" IN ('customer', 'seller', 'platform'));
ALTER TABLE "refunds"
    ADD COLUMN "items_amount_yer" INTEGER,
    ADD COLUMN "delivery_fee_amount_yer" INTEGER NOT NULL DEFAULT 0,
    ADD COLUMN "delivery_fee_bearer" TEXT;
ALTER TABLE "refunds" ADD CONSTRAINT "refunds_delivery_fee_components_check" CHECK (
    "delivery_fee_amount_yer" >= 0
    AND ("items_amount_yer" IS NULL OR "items_amount_yer" >= 0)
    AND ("items_amount_yer" IS NULL
         OR "amount_yer" = "items_amount_yer" + "delivery_fee_amount_yer")
    AND ("delivery_fee_bearer" IS NULL
         OR "delivery_fee_bearer" IN ('customer', 'seller', 'platform'))
    AND ("delivery_fee_amount_yer" = 0
         OR "delivery_fee_bearer" IN ('seller', 'platform'))
);

-- رسم تحمّله البائع: خصم موثق من القابل للتسوية.
ALTER TABLE "seller_payables"
    ADD COLUMN "delivery_fee_charge_yer" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "seller_payables" ADD CONSTRAINT "seller_payables_delivery_fee_charge_check"
    CHECK ("delivery_fee_charge_yer" >= 0);

-- حركات دفتر جديدة لرسم التوصيل عند الإرجاع (لا تعديل قيود سابقة).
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
        'delivery_fee_seller_charge', 'delivery_fee_platform_cost'));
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
          'delivery_fee_platform_cost')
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
      AND ("entry_type" NOT IN ('seller_payout_paid', 'seller_debit_due',
          'seller_debit_repaid')
        OR ("seller_id" IS NOT NULL AND "seller_payable_id" IS NOT NULL
          AND "order_id" IS NOT NULL))
      AND ("entry_type" <> 'seller_payout_paid'
        OR "seller_settlement_id" IS NOT NULL)
      AND ("entry_type" <> 'delivery_fee_seller_charge'
        OR ("seller_id" IS NOT NULL AND "seller_payable_id" IS NOT NULL
          AND "order_id" IS NOT NULL AND "refund_id" IS NOT NULL))
      AND ("entry_type" <> 'delivery_fee_platform_cost'
        OR ("order_id" IS NOT NULL AND "refund_id" IS NOT NULL))
    );
