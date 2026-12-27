-- DB-5: الطلبات والإتمام في PostgreSQL بمعاملة واحدة.
-- orders/order_items/order_audit_log/order_number_counters، وربط
-- coupon_redemptions/coupon_audit_log/idempotency_keys بالطلب بمفاتيح
-- أجنبية حقيقية. ملاحظة انتقال: صفوف DB-4 الانتقالية (redeemed/completed)
-- التي تشير إلى طلب ذاكري ضاع ستوقف إضافة المفتاح الأجنبي بخطأ صريح
-- بدل حذفها صامتاً — تُحلّ يدوياً قبل الترحيل في أي قاعدة تطوير قديمة.
-- القاعدة الحالية والفارغة نظيفتان منها (مختبَر).

-- CreateTable
CREATE TABLE "orders" (
    "id" TEXT NOT NULL,
    "seq" SERIAL NOT NULL,
    "customer_id" TEXT NOT NULL,
    "order_number" TEXT NOT NULL,
    "customer_name" TEXT NOT NULL,
    "phone" TEXT NOT NULL,
    "governorate_code" TEXT NOT NULL,
    "district_code" TEXT NOT NULL,
    "address" TEXT NOT NULL,
    "notes" TEXT,
    "payment_method" TEXT NOT NULL DEFAULT 'cod',
    "status" TEXT NOT NULL DEFAULT 'pending_confirmation',
    "subtotal_yer" INTEGER NOT NULL,
    "discount_yer" INTEGER NOT NULL DEFAULT 0,
    "coupon_code" TEXT,
    "delivery_fee_yer" INTEGER NOT NULL,
    "total_yer" INTEGER NOT NULL,
    "currency" CHAR(3) NOT NULL DEFAULT 'YER',
    "snapshot_address_id" TEXT,
    "snapshot_recipient_name" TEXT,
    "snapshot_phone" TEXT,
    "snapshot_governorate_code" TEXT,
    "snapshot_district_code" TEXT,
    "snapshot_neighborhood" TEXT,
    "snapshot_street" TEXT,
    "snapshot_landmark" TEXT,
    "snapshot_notes" TEXT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "orders_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "order_items" (
    "id" TEXT NOT NULL,
    "seq" SERIAL NOT NULL,
    "order_id" TEXT NOT NULL,
    "product_id" TEXT NOT NULL,
    "variant_id" TEXT NOT NULL,
    "seller_id" TEXT,
    "product_name_ar" TEXT,
    "product_name_en" TEXT,
    "variant_name_ar" TEXT,
    "variant_name_en" TEXT,
    "seller_name_ar" TEXT,
    "seller_name_en" TEXT,
    "quantity" INTEGER NOT NULL,
    "unit_price_yer" INTEGER NOT NULL,
    "line_total_yer" INTEGER NOT NULL,
    "sort_order" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "order_items_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "order_audit_log" (
    "id" TEXT NOT NULL,
    "seq" SERIAL NOT NULL,
    "order_id" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "actor_user_id" TEXT,
    "actor_role" TEXT,
    "from_status" TEXT,
    "to_status" TEXT NOT NULL,
    "at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "order_audit_log_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "order_number_counters" (
    "day" TEXT NOT NULL,
    "last_value" INTEGER NOT NULL,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "order_number_counters_pkey" PRIMARY KEY ("day")
);

-- CreateIndex
CREATE UNIQUE INDEX "orders_seq_key" ON "orders"("seq");

-- CreateIndex
CREATE UNIQUE INDEX "orders_order_number_key" ON "orders"("order_number");

-- CreateIndex
CREATE INDEX "orders_customer_id_created_at_idx" ON "orders"("customer_id", "created_at" DESC);

-- CreateIndex
CREATE INDEX "orders_customer_id_status_idx" ON "orders"("customer_id", "status");

-- CreateIndex
CREATE INDEX "orders_status_created_at_idx" ON "orders"("status", "created_at");

-- CreateIndex
CREATE INDEX "orders_phone_idx" ON "orders"("phone");

-- CreateIndex
CREATE INDEX "orders_governorate_code_district_code_idx" ON "orders"("governorate_code", "district_code");

-- CreateIndex
CREATE INDEX "orders_coupon_code_idx" ON "orders"("coupon_code");

-- CreateIndex
CREATE UNIQUE INDEX "order_items_seq_key" ON "order_items"("seq");

-- CreateIndex
CREATE INDEX "order_items_order_id_sort_order_idx" ON "order_items"("order_id", "sort_order");

-- CreateIndex
CREATE INDEX "order_items_seller_id_idx" ON "order_items"("seller_id");

-- CreateIndex
CREATE INDEX "order_items_product_id_idx" ON "order_items"("product_id");

-- CreateIndex
CREATE INDEX "order_items_variant_id_idx" ON "order_items"("variant_id");

-- CreateIndex
CREATE UNIQUE INDEX "order_items_order_id_product_id_variant_id_key" ON "order_items"("order_id", "product_id", "variant_id");

-- CreateIndex
CREATE UNIQUE INDEX "order_audit_log_seq_key" ON "order_audit_log"("seq");

-- CreateIndex
CREATE INDEX "order_audit_log_order_id_seq_idx" ON "order_audit_log"("order_id", "seq");

-- CreateIndex
CREATE INDEX "order_audit_log_action_at_idx" ON "order_audit_log"("action", "at");

-- AddForeignKey
ALTER TABLE "coupon_redemptions" ADD CONSTRAINT "coupon_redemptions_order_id_fkey" FOREIGN KEY ("order_id") REFERENCES "orders"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "coupon_audit_log" ADD CONSTRAINT "coupon_audit_log_order_id_fkey" FOREIGN KEY ("order_id") REFERENCES "orders"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "idempotency_keys" ADD CONSTRAINT "idempotency_keys_order_id_fkey" FOREIGN KEY ("order_id") REFERENCES "orders"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "orders" ADD CONSTRAINT "orders_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "orders" ADD CONSTRAINT "orders_governorate_code_district_code_fkey" FOREIGN KEY ("governorate_code", "district_code") REFERENCES "districts"("governorate_code", "code") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "orders" ADD CONSTRAINT "orders_coupon_code_fkey" FOREIGN KEY ("coupon_code") REFERENCES "coupons"("code") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "order_items" ADD CONSTRAINT "order_items_order_id_fkey" FOREIGN KEY ("order_id") REFERENCES "orders"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "order_items" ADD CONSTRAINT "order_items_product_id_fkey" FOREIGN KEY ("product_id") REFERENCES "products"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "order_items" ADD CONSTRAINT "order_items_variant_id_product_id_fkey" FOREIGN KEY ("variant_id", "product_id") REFERENCES "product_variants"("id", "product_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "order_items" ADD CONSTRAINT "order_items_seller_id_fkey" FOREIGN KEY ("seller_id") REFERENCES "sellers"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "order_audit_log" ADD CONSTRAINT "order_audit_log_order_id_fkey" FOREIGN KEY ("order_id") REFERENCES "orders"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- قيود فحص: حالات ومال صحيح بالريال وأشكال لقطة/تدقيق ضمن عقد API حرفياً.
ALTER TABLE "orders"
  ADD CONSTRAINT "orders_status_valid"
    CHECK ("status" IN ('pending_confirmation', 'confirmed', 'preparing',
      'out_for_delivery', 'delivered', 'cancelled')),
  ADD CONSTRAINT "orders_payment_method_cod"
    CHECK ("payment_method" = 'cod'),
  ADD CONSTRAINT "orders_currency_yer"
    CHECK ("currency" = 'YER'),
  ADD CONSTRAINT "orders_amounts_nonnegative"
    CHECK ("subtotal_yer" >= 0 AND "discount_yer" >= 0
      AND "delivery_fee_yer" >= 0 AND "total_yer" >= 0),
  ADD CONSTRAINT "orders_discount_within_subtotal"
    CHECK ("discount_yer" <= "subtotal_yer"),
  ADD CONSTRAINT "orders_total_identity"
    CHECK ("total_yer" = "subtotal_yer" - "discount_yer" + "delivery_fee_yer"),
  ADD CONSTRAINT "orders_coupon_discount_shape"
    CHECK ("coupon_code" IS NULL OR "discount_yer" > 0),
  ADD CONSTRAINT "orders_phone_yemeni"
    CHECK ("phone" ~ '^\+9677[0-9]{8}$'),
  ADD CONSTRAINT "orders_customer_name_nonempty"
    CHECK (length(btrim("customer_name")) >= 2),
  ADD CONSTRAINT "orders_address_nonempty"
    CHECK (length(btrim("address")) >= 3),
  ADD CONSTRAINT "orders_order_number_pattern"
    CHECK ("order_number" ~ '^YM-[0-9]{8}-[0-9]{4,}$'),
  ADD CONSTRAINT "orders_snapshot_shape"
    CHECK (
      ("snapshot_recipient_name" IS NULL AND "snapshot_phone" IS NULL
        AND "snapshot_governorate_code" IS NULL
        AND "snapshot_district_code" IS NULL AND "snapshot_street" IS NULL)
      OR
      ("snapshot_recipient_name" IS NOT NULL AND "snapshot_phone" IS NOT NULL
        AND "snapshot_governorate_code" IS NOT NULL
        AND "snapshot_district_code" IS NOT NULL
        AND "snapshot_street" IS NOT NULL)
    ),
  ADD CONSTRAINT "orders_snapshot_phone_yemeni"
    CHECK ("snapshot_phone" IS NULL
      OR "snapshot_phone" ~ '^\+9677[0-9]{8}$');
ALTER TABLE "order_items"
  ADD CONSTRAINT "order_items_quantity_positive"
    CHECK ("quantity" > 0),
  ADD CONSTRAINT "order_items_amounts_nonnegative"
    CHECK ("unit_price_yer" >= 0 AND "line_total_yer" >= 0),
  ADD CONSTRAINT "order_items_line_total_identity"
    CHECK ("line_total_yer" = "quantity" * "unit_price_yer"),
  ADD CONSTRAINT "order_items_sort_order_nonnegative"
    CHECK ("sort_order" >= 0);
ALTER TABLE "order_audit_log"
  ADD CONSTRAINT "order_audit_log_action_valid"
    CHECK ("action" IN ('created', 'status_changed', 'cancelled')),
  ADD CONSTRAINT "order_audit_log_to_status_valid"
    CHECK ("to_status" IN ('pending_confirmation', 'confirmed', 'preparing',
      'out_for_delivery', 'delivered', 'cancelled')),
  ADD CONSTRAINT "order_audit_log_from_status_valid"
    CHECK ("from_status" IS NULL OR "from_status" IN
      ('pending_confirmation', 'confirmed', 'preparing',
       'out_for_delivery', 'delivered', 'cancelled')),
  ADD CONSTRAINT "order_audit_log_shape"
    CHECK (
      ("action" = 'created' AND "from_status" IS NULL
        AND "to_status" = 'pending_confirmation')
      OR
      ("action" = 'cancelled' AND "from_status" IS NOT NULL
        AND "to_status" = 'cancelled')
      OR
      ("action" = 'status_changed' AND "from_status" IS NOT NULL
        AND "from_status" <> "to_status")
    );
ALTER TABLE "order_number_counters"
  ADD CONSTRAINT "order_number_counters_day_pattern"
    CHECK ("day" ~ '^[0-9]{8}$'),
  ADD CONSTRAINT "order_number_counters_last_value_positive"
    CHECK ("last_value" > 0);
