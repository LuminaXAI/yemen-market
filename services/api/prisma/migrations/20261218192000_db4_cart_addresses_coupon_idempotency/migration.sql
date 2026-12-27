-- DB-4: سلة العميل وعناوينه وكوبون أول طلب وعدم تكرار الإتمام.
-- حد الانتقال حتى DB-5: الطلب ذاكري، فلا FK من order_id/order_number
-- في الاستخدام/المفتاح/التدقيق إلى جدول طلبات غير موجود بعد.

-- CreateTable
CREATE TABLE "carts" (
    "customer_id" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "carts_pkey" PRIMARY KEY ("customer_id")
);

-- CreateTable
CREATE TABLE "cart_items" (
    "seq" SERIAL NOT NULL,
    "customer_id" TEXT NOT NULL,
    "product_id" TEXT NOT NULL,
    "variant_id" TEXT NOT NULL,
    "seller_id" TEXT,
    "quantity" INTEGER NOT NULL,
    "unit_price_at_add_yer" INTEGER NOT NULL,
    "product_name_ar" TEXT,
    "product_name_en" TEXT,
    "variant_name_ar" TEXT,
    "variant_name_en" TEXT,
    "added_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "cart_items_pkey" PRIMARY KEY ("customer_id","product_id","variant_id")
);

-- CreateTable
CREATE TABLE "customer_addresses" (
    "id" TEXT NOT NULL,
    "seq" SERIAL NOT NULL,
    "customer_id" TEXT NOT NULL,
    "label" TEXT,
    "recipient_name" TEXT NOT NULL,
    "phone" TEXT NOT NULL,
    "governorate_code" TEXT NOT NULL,
    "district_code" TEXT NOT NULL,
    "neighborhood" TEXT,
    "street" TEXT NOT NULL,
    "landmark" TEXT,
    "notes" TEXT,
    "is_default" BOOLEAN NOT NULL DEFAULT false,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "customer_addresses_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "coupons" (
    "code" TEXT NOT NULL,
    "percent_off" INTEGER NOT NULL,
    "max_discount_yer" INTEGER NOT NULL,
    "min_subtotal_yer" INTEGER NOT NULL,
    "first_order_only" BOOLEAN NOT NULL DEFAULT true,
    "is_active" BOOLEAN NOT NULL DEFAULT true,
    "valid_from" TIMESTAMPTZ(6) NOT NULL,
    "valid_until" TIMESTAMPTZ(6) NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "coupons_pkey" PRIMARY KEY ("code")
);

-- CreateTable
CREATE TABLE "coupon_redemptions" (
    "id" TEXT NOT NULL,
    "seq" SERIAL NOT NULL,
    "customer_id" TEXT NOT NULL,
    "coupon_code" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'claimed',
    "operation_id" TEXT NOT NULL,
    "discount_yer" INTEGER NOT NULL,
    "order_id" TEXT,
    "order_number" TEXT,
    "claimed_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "claim_expires_at" TIMESTAMPTZ(6) NOT NULL,
    "redeemed_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "coupon_redemptions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "coupon_audit_log" (
    "id" TEXT NOT NULL,
    "seq" SERIAL NOT NULL,
    "action" TEXT NOT NULL,
    "customer_id" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "order_id" TEXT,
    "discount_yer" INTEGER,
    "reason_code" TEXT,
    "source" TEXT NOT NULL,
    "at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "coupon_audit_log_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "idempotency_keys" (
    "customer_id" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "fingerprint" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'processing',
    "claim_token" TEXT NOT NULL,
    "order_id" TEXT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,
    "expires_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "idempotency_keys_pkey" PRIMARY KEY ("customer_id","key")
);

-- CreateIndex
CREATE UNIQUE INDEX "cart_items_seq_key" ON "cart_items"("seq");

-- CreateIndex
CREATE INDEX "cart_items_product_id_idx" ON "cart_items"("product_id");

-- CreateIndex
CREATE INDEX "cart_items_variant_id_idx" ON "cart_items"("variant_id");

-- CreateIndex
CREATE INDEX "cart_items_seller_id_idx" ON "cart_items"("seller_id");

-- CreateIndex
CREATE UNIQUE INDEX "customer_addresses_seq_key" ON "customer_addresses"("seq");

-- CreateIndex
CREATE INDEX "customer_addresses_customer_id_is_default_idx" ON "customer_addresses"("customer_id", "is_default");

-- CreateIndex
CREATE INDEX "customer_addresses_customer_id_seq_idx" ON "customer_addresses"("customer_id", "seq");

-- CreateIndex
CREATE INDEX "customer_addresses_governorate_code_district_code_idx" ON "customer_addresses"("governorate_code", "district_code");

-- CreateIndex
CREATE UNIQUE INDEX "coupon_redemptions_seq_key" ON "coupon_redemptions"("seq");

-- CreateIndex
CREATE INDEX "coupon_redemptions_coupon_code_status_idx" ON "coupon_redemptions"("coupon_code", "status");

-- CreateIndex
CREATE INDEX "coupon_redemptions_order_id_idx" ON "coupon_redemptions"("order_id");

-- CreateIndex
CREATE UNIQUE INDEX "coupon_redemptions_customer_id_coupon_code_key" ON "coupon_redemptions"("customer_id", "coupon_code");

-- CreateIndex
CREATE UNIQUE INDEX "coupon_audit_log_seq_key" ON "coupon_audit_log"("seq");

-- CreateIndex
CREATE INDEX "coupon_audit_log_customer_id_at_idx" ON "coupon_audit_log"("customer_id", "at");

-- CreateIndex
CREATE INDEX "coupon_audit_log_code_at_idx" ON "coupon_audit_log"("code", "at");

-- CreateIndex
CREATE INDEX "coupon_audit_log_action_at_idx" ON "coupon_audit_log"("action", "at");

-- CreateIndex
CREATE INDEX "idempotency_keys_expires_at_idx" ON "idempotency_keys"("expires_at");

-- CreateIndex
CREATE INDEX "idempotency_keys_order_id_idx" ON "idempotency_keys"("order_id");

-- CreateIndex
CREATE UNIQUE INDEX "product_variants_id_product_id_key" ON "product_variants"("id", "product_id");

-- AddForeignKey
ALTER TABLE "carts" ADD CONSTRAINT "carts_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cart_items" ADD CONSTRAINT "cart_items_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "carts"("customer_id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cart_items" ADD CONSTRAINT "cart_items_product_id_fkey" FOREIGN KEY ("product_id") REFERENCES "products"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cart_items" ADD CONSTRAINT "cart_items_variant_id_product_id_fkey" FOREIGN KEY ("variant_id", "product_id") REFERENCES "product_variants"("id", "product_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cart_items" ADD CONSTRAINT "cart_items_seller_id_fkey" FOREIGN KEY ("seller_id") REFERENCES "sellers"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "customer_addresses" ADD CONSTRAINT "customer_addresses_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "customer_addresses" ADD CONSTRAINT "customer_addresses_governorate_code_district_code_fkey" FOREIGN KEY ("governorate_code", "district_code") REFERENCES "districts"("governorate_code", "code") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "coupon_redemptions" ADD CONSTRAINT "coupon_redemptions_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "coupon_redemptions" ADD CONSTRAINT "coupon_redemptions_coupon_code_fkey" FOREIGN KEY ("coupon_code") REFERENCES "coupons"("code") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "coupon_audit_log" ADD CONSTRAINT "coupon_audit_log_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "idempotency_keys" ADD CONSTRAINT "idempotency_keys_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- عنوان افتراضي واحد لكل عميل: فهرس جزئي حارس أخير خلف قفل العملية.
CREATE UNIQUE INDEX "customer_addresses_one_default_per_customer"
  ON "customer_addresses" ("customer_id")
  WHERE "is_default";

-- قيود فحص: كميات ومبالغ وحالات ونوافذ ضمن عقد API حرفياً.
ALTER TABLE "cart_items"
  ADD CONSTRAINT "cart_items_quantity_range"
    CHECK ("quantity" >= 1 AND "quantity" <= 20),
  ADD CONSTRAINT "cart_items_unit_price_nonnegative"
    CHECK ("unit_price_at_add_yer" >= 0);
ALTER TABLE "customer_addresses"
  ADD CONSTRAINT "customer_addresses_recipient_nonempty"
    CHECK (length(btrim("recipient_name")) >= 2),
  ADD CONSTRAINT "customer_addresses_street_nonempty"
    CHECK (length(btrim("street")) >= 3),
  ADD CONSTRAINT "customer_addresses_phone_yemeni"
    CHECK ("phone" ~ '^\+9677[0-9]{8}$');
ALTER TABLE "coupons"
  ADD CONSTRAINT "coupons_code_pattern"
    CHECK ("code" ~ '^[A-Z0-9][A-Z0-9-]{2,31}$'),
  ADD CONSTRAINT "coupons_percent_range"
    CHECK ("percent_off" >= 1 AND "percent_off" <= 100),
  ADD CONSTRAINT "coupons_amounts_nonnegative"
    CHECK ("max_discount_yer" >= 0 AND "min_subtotal_yer" >= 0),
  ADD CONSTRAINT "coupons_valid_window"
    CHECK ("valid_until" > "valid_from");
ALTER TABLE "coupon_redemptions"
  ADD CONSTRAINT "coupon_redemptions_status_valid"
    CHECK ("status" IN ('claimed', 'redeemed')),
  ADD CONSTRAINT "coupon_redemptions_discount_positive"
    CHECK ("discount_yer" > 0),
  ADD CONSTRAINT "coupon_redemptions_operation_nonempty"
    CHECK (length(btrim("operation_id")) > 0),
  ADD CONSTRAINT "coupon_redemptions_claim_window"
    CHECK ("claim_expires_at" > "claimed_at"),
  ADD CONSTRAINT "coupon_redemptions_state_shape"
    CHECK (
      ("status" = 'claimed' AND "order_id" IS NULL
        AND "order_number" IS NULL AND "redeemed_at" IS NULL)
      OR
      ("status" = 'redeemed' AND "order_id" IS NOT NULL
        AND "order_number" IS NOT NULL AND "redeemed_at" IS NOT NULL)
    );
ALTER TABLE "coupon_audit_log"
  ADD CONSTRAINT "coupon_audit_log_action_valid"
    CHECK ("action" IN ('coupon_applied', 'coupon_rejected')),
  ADD CONSTRAINT "coupon_audit_log_source_valid"
    CHECK ("source" IN ('preview', 'checkout')),
  ADD CONSTRAINT "coupon_audit_log_discount_nonnegative"
    CHECK ("discount_yer" IS NULL OR "discount_yer" >= 0),
  ADD CONSTRAINT "coupon_audit_log_code_nonempty"
    CHECK (length(btrim("code")) > 0);
ALTER TABLE "idempotency_keys"
  ADD CONSTRAINT "idempotency_keys_status_valid"
    CHECK ("status" IN ('processing', 'completed')),
  ADD CONSTRAINT "idempotency_keys_key_pattern"
    CHECK ("key" ~ '^[A-Za-z0-9][A-Za-z0-9_-]{7,127}$'),
  ADD CONSTRAINT "idempotency_keys_fingerprint_hex"
    CHECK ("fingerprint" ~ '^[0-9a-f]{64}$'),
  ADD CONSTRAINT "idempotency_keys_claim_nonempty"
    CHECK (length(btrim("claim_token")) > 0),
  ADD CONSTRAINT "idempotency_keys_state_shape"
    CHECK (
      ("status" = 'processing' AND "order_id" IS NULL)
      OR
      ("status" = 'completed' AND "order_id" IS NOT NULL)
    ),
  ADD CONSTRAINT "idempotency_keys_expiry_after_create"
    CHECK ("expires_at" > "created_at");
