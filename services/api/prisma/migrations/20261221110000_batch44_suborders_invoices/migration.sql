-- الدفعة 44: طلبات فرعية لكل بائع وفواتير وإشعارات دائنة.
-- لقطات مالية لا تتغير لاحقاً، رقم فاتورة/إشعار متسلسل ذري
-- بعدّاد نطاق (تجريبي/حقيقي منفصلان)، إصدار مرة واحدة فقط
-- لكل فرعي، إبطال بسبب وتدقيق بلا حذف، وإشعار دائن لا
-- يتجاوز الفاتورة ولا يتكرر بمفتاح أو مصدر واحد.
-- لا فواتير مزروعة في Seed؛ الإصدار فعل صريح فقط.

CREATE TABLE "seller_suborders" (
    "id" TEXT NOT NULL,
    "seq" SERIAL NOT NULL,
    "order_id" TEXT NOT NULL,
    "seller_id" TEXT NOT NULL,
    "suborder_number" TEXT NOT NULL,
    "order_number" TEXT NOT NULL,
    "seller_name_ar" TEXT,
    "seller_name_en" TEXT,
    "items_subtotal_yer" INTEGER NOT NULL,
    "coupon_discount_share_yer" INTEGER NOT NULL DEFAULT 0,
    "coupon_bearer" TEXT,
    "delivery_discount_share_yer" INTEGER NOT NULL DEFAULT 0,
    "loyalty_discount_share_yer" INTEGER NOT NULL DEFAULT 0,
    "delivery_fee_share_yer" INTEGER NOT NULL DEFAULT 0,
    "total_yer" INTEGER NOT NULL,
    "commission_rule_id" TEXT,
    "commission_percent_bps" INTEGER NOT NULL DEFAULT 0,
    "commission_fixed_yer" INTEGER NOT NULL DEFAULT 0,
    "commission_yer" INTEGER NOT NULL DEFAULT 0,
    "net_payable_yer" INTEGER NOT NULL,
    "payment_method" TEXT NOT NULL,
    "currency" CHAR(3) NOT NULL DEFAULT 'YER',
    "is_demo" BOOLEAN NOT NULL DEFAULT false,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "seller_suborders_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "seller_suborders_money_valid" CHECK (
        "items_subtotal_yer" >= 0 AND "coupon_discount_share_yer" >= 0
        AND "delivery_discount_share_yer" >= 0
        AND "loyalty_discount_share_yer" >= 0
        AND "delivery_fee_share_yer" >= 0 AND "total_yer" >= 0
        AND "commission_percent_bps" BETWEEN 0 AND 10000
        AND "commission_fixed_yer" >= 0 AND "commission_yer" >= 0
        AND "net_payable_yer" >= 0),
    CONSTRAINT "seller_suborders_total_valid" CHECK (
        "total_yer" = "items_subtotal_yer" - "coupon_discount_share_yer"
        - "loyalty_discount_share_yer" + "delivery_fee_share_yer")
);
CREATE UNIQUE INDEX "seller_suborders_seq_key" ON "seller_suborders"("seq");
CREATE UNIQUE INDEX "seller_suborders_suborder_number_key" ON "seller_suborders"("suborder_number");
CREATE UNIQUE INDEX "seller_suborders_order_id_seller_id_key" ON "seller_suborders"("order_id", "seller_id");
CREATE INDEX "seller_suborders_seller_id_created_at_idx" ON "seller_suborders"("seller_id", "created_at" DESC);
CREATE INDEX "seller_suborders_order_id_seq_idx" ON "seller_suborders"("order_id", "seq");
ALTER TABLE "seller_suborders" ADD CONSTRAINT "seller_suborders_order_id_fkey"
    FOREIGN KEY ("order_id") REFERENCES "orders"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "seller_suborders" ADD CONSTRAINT "seller_suborders_seller_id_fkey"
    FOREIGN KEY ("seller_id") REFERENCES "sellers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "order_items" ADD COLUMN "suborder_id" TEXT;
CREATE INDEX "order_items_suborder_id_idx" ON "order_items"("suborder_id");
ALTER TABLE "order_items" ADD CONSTRAINT "order_items_suborder_id_fkey"
    FOREIGN KEY ("suborder_id") REFERENCES "seller_suborders"("id") ON DELETE SET NULL ON UPDATE CASCADE;

CREATE TABLE "invoice_number_counters" (
    "scope" TEXT NOT NULL,
    "last_value" INTEGER NOT NULL,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "invoice_number_counters_pkey" PRIMARY KEY ("scope"),
    CONSTRAINT "invoice_number_counters_value_valid" CHECK ("last_value" >= 0)
);

CREATE TABLE "invoices" (
    "id" TEXT NOT NULL,
    "seq" SERIAL NOT NULL,
    "invoice_number" TEXT NOT NULL,
    "suborder_id" TEXT NOT NULL,
    "order_id" TEXT NOT NULL,
    "seller_id" TEXT NOT NULL,
    "customer_id" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'issued',
    "order_number" TEXT NOT NULL,
    "suborder_number" TEXT NOT NULL,
    "seller_name_ar" TEXT,
    "seller_name_en" TEXT,
    "customer_name" TEXT NOT NULL,
    "customer_phone" TEXT NOT NULL,
    "governorate_code" TEXT NOT NULL,
    "district_code" TEXT NOT NULL,
    "address" TEXT NOT NULL,
    "payment_method" TEXT NOT NULL,
    "items_subtotal_yer" INTEGER NOT NULL,
    "coupon_discount_share_yer" INTEGER NOT NULL DEFAULT 0,
    "coupon_bearer" TEXT,
    "delivery_discount_share_yer" INTEGER NOT NULL DEFAULT 0,
    "loyalty_discount_share_yer" INTEGER NOT NULL DEFAULT 0,
    "delivery_fee_share_yer" INTEGER NOT NULL DEFAULT 0,
    "total_yer" INTEGER NOT NULL,
    "commission_rule_id" TEXT,
    "commission_percent_bps" INTEGER NOT NULL DEFAULT 0,
    "commission_fixed_yer" INTEGER NOT NULL DEFAULT 0,
    "commission_yer" INTEGER NOT NULL DEFAULT 0,
    "net_payable_yer" INTEGER NOT NULL,
    "currency" CHAR(3) NOT NULL DEFAULT 'YER',
    "is_demo" BOOLEAN NOT NULL DEFAULT false,
    "issued_by_user_id" TEXT NOT NULL,
    "issued_by_role" TEXT NOT NULL,
    "issued_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "idempotency_key" TEXT,
    "void_reason" TEXT,
    "voided_by_user_id" TEXT,
    "voided_at" TIMESTAMPTZ(6),
    "version" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "invoices_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "invoices_status_valid" CHECK ("status" IN ('issued', 'void')),
    CONSTRAINT "invoices_void_valid" CHECK (
        ("status" = 'issued' AND "void_reason" IS NULL AND "voided_at" IS NULL)
        OR ("status" = 'void' AND "void_reason" IS NOT NULL
            AND length(btrim("void_reason")) > 0 AND "voided_at" IS NOT NULL)),
    CONSTRAINT "invoices_money_valid" CHECK (
        "items_subtotal_yer" >= 0 AND "coupon_discount_share_yer" >= 0
        AND "delivery_discount_share_yer" >= 0
        AND "loyalty_discount_share_yer" >= 0
        AND "delivery_fee_share_yer" >= 0 AND "total_yer" >= 0
        AND "commission_percent_bps" BETWEEN 0 AND 10000
        AND "commission_fixed_yer" >= 0 AND "commission_yer" >= 0
        AND "net_payable_yer" >= 0 AND "version" >= 0),
    CONSTRAINT "invoices_total_valid" CHECK (
        "total_yer" = "items_subtotal_yer" - "coupon_discount_share_yer"
        - "loyalty_discount_share_yer" + "delivery_fee_share_yer")
);
CREATE UNIQUE INDEX "invoices_seq_key" ON "invoices"("seq");
CREATE UNIQUE INDEX "invoices_invoice_number_key" ON "invoices"("invoice_number");
CREATE UNIQUE INDEX "invoices_suborder_id_key" ON "invoices"("suborder_id");
CREATE UNIQUE INDEX "invoices_idempotency_key_key" ON "invoices"("idempotency_key");
CREATE INDEX "invoices_customer_id_issued_at_idx" ON "invoices"("customer_id", "issued_at" DESC);
CREATE INDEX "invoices_seller_id_issued_at_idx" ON "invoices"("seller_id", "issued_at" DESC);
CREATE INDEX "invoices_status_issued_at_idx" ON "invoices"("status", "issued_at" DESC);
CREATE INDEX "invoices_order_id_idx" ON "invoices"("order_id");
ALTER TABLE "invoices" ADD CONSTRAINT "invoices_suborder_id_fkey"
    FOREIGN KEY ("suborder_id") REFERENCES "seller_suborders"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "invoices" ADD CONSTRAINT "invoices_order_id_fkey"
    FOREIGN KEY ("order_id") REFERENCES "orders"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "invoices" ADD CONSTRAINT "invoices_seller_id_fkey"
    FOREIGN KEY ("seller_id") REFERENCES "sellers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "invoices" ADD CONSTRAINT "invoices_customer_id_fkey"
    FOREIGN KEY ("customer_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE TABLE "invoice_lines" (
    "id" TEXT NOT NULL,
    "seq" SERIAL NOT NULL,
    "invoice_id" TEXT NOT NULL,
    "order_item_id" TEXT,
    "product_id" TEXT NOT NULL,
    "variant_id" TEXT NOT NULL,
    "product_name_ar" TEXT,
    "product_name_en" TEXT,
    "variant_name_ar" TEXT,
    "variant_name_en" TEXT,
    "quantity" INTEGER NOT NULL,
    "unit_price_yer" INTEGER NOT NULL,
    "line_total_yer" INTEGER NOT NULL,
    "sort_order" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "invoice_lines_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "invoice_lines_valid" CHECK (
        "quantity" > 0 AND "unit_price_yer" >= 0
        AND "line_total_yer" = "quantity" * "unit_price_yer")
);
CREATE UNIQUE INDEX "invoice_lines_seq_key" ON "invoice_lines"("seq");
CREATE INDEX "invoice_lines_invoice_id_sort_order_idx" ON "invoice_lines"("invoice_id", "sort_order");
ALTER TABLE "invoice_lines" ADD CONSTRAINT "invoice_lines_invoice_id_fkey"
    FOREIGN KEY ("invoice_id") REFERENCES "invoices"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE TABLE "credit_notes" (
    "id" TEXT NOT NULL,
    "seq" SERIAL NOT NULL,
    "credit_note_number" TEXT NOT NULL,
    "invoice_id" TEXT NOT NULL,
    "amount_yer" INTEGER NOT NULL,
    "reason" TEXT NOT NULL,
    "source_type" TEXT NOT NULL,
    "source_ref" TEXT,
    "currency" CHAR(3) NOT NULL DEFAULT 'YER',
    "is_demo" BOOLEAN NOT NULL DEFAULT false,
    "issued_by_user_id" TEXT NOT NULL,
    "issued_by_role" TEXT NOT NULL,
    "idempotency_key" TEXT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "credit_notes_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "credit_notes_valid" CHECK (
        "amount_yer" > 0 AND length(btrim("reason")) > 0
        AND "source_type" IN ('cancellation', 'return', 'refund', 'manual_correction'))
);
CREATE UNIQUE INDEX "credit_notes_seq_key" ON "credit_notes"("seq");
CREATE UNIQUE INDEX "credit_notes_credit_note_number_key" ON "credit_notes"("credit_note_number");
CREATE UNIQUE INDEX "credit_notes_idempotency_key_key" ON "credit_notes"("idempotency_key");
CREATE UNIQUE INDEX "credit_notes_source_unique"
    ON "credit_notes"("invoice_id", "source_type", "source_ref")
    WHERE "source_ref" IS NOT NULL;
CREATE INDEX "credit_notes_invoice_id_seq_idx" ON "credit_notes"("invoice_id", "seq");
ALTER TABLE "credit_notes" ADD CONSTRAINT "credit_notes_invoice_id_fkey"
    FOREIGN KEY ("invoice_id") REFERENCES "invoices"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE TABLE "invoice_audit_log" (
    "id" TEXT NOT NULL,
    "seq" SERIAL NOT NULL,
    "entity_type" TEXT NOT NULL,
    "entity_id" TEXT NOT NULL,
    "invoice_id" TEXT,
    "action" TEXT NOT NULL,
    "actor_user_id" TEXT NOT NULL,
    "actor_role" TEXT NOT NULL,
    "reason" TEXT,
    "metadata" JSONB NOT NULL DEFAULT '{}',
    "at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "invoice_audit_log_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "invoice_audit_log_seq_key" ON "invoice_audit_log"("seq");
CREATE INDEX "invoice_audit_log_entity_type_entity_id_seq_idx"
    ON "invoice_audit_log"("entity_type", "entity_id", "seq");
CREATE INDEX "invoice_audit_log_invoice_id_seq_idx"
    ON "invoice_audit_log"("invoice_id", "seq");
CREATE INDEX "invoice_audit_log_action_at_idx" ON "invoice_audit_log"("action", "at");
ALTER TABLE "invoice_audit_log" ADD CONSTRAINT "invoice_audit_log_invoice_id_fkey"
    FOREIGN KEY ("invoice_id") REFERENCES "invoices"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
