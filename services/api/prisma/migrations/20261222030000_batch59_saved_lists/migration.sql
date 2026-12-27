-- الدفعة 59: قوائم تسوق العميل المحفوظة والحفظ لاحقاً.
-- قوائم خاصة بلا مشاركة عامة؛ افتراضية واحدة لكل عميل بفهرس
-- جزئي تُنشأ كسولاً عند أول نقل من السلة. سطر بلقطة سعر/أسماء
-- عند الإضافة والعرض بالحالي وحده، وسجل عملية/تدقيق بمفتاح
-- عدم تكرار اختياري للعمليات الجماعية يدخل التدقيق الموحد.
-- لا طلب ولا حجز مخزون ولا حركة مالية في هذه الجداول.
CREATE TABLE "customer_saved_lists" (
    "id" TEXT NOT NULL,
    "seq" SERIAL NOT NULL,
    "customer_id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "is_default" BOOLEAN NOT NULL DEFAULT false,
    "version" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "customer_saved_lists_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "customer_saved_lists_name_check"
        CHECK (char_length(btrim("name")) BETWEEN 1 AND 60),
    CONSTRAINT "customer_saved_lists_version_check" CHECK ("version" >= 0)
);
CREATE UNIQUE INDEX "customer_saved_lists_seq_key"
    ON "customer_saved_lists"("seq");
CREATE UNIQUE INDEX "customer_saved_lists_one_default_key"
    ON "customer_saved_lists"("customer_id") WHERE "is_default";
CREATE INDEX "customer_saved_lists_customer_default_seq_idx"
    ON "customer_saved_lists"("customer_id", "is_default", "seq");
ALTER TABLE "customer_saved_lists"
    ADD CONSTRAINT "customer_saved_lists_customer_id_fkey"
    FOREIGN KEY ("customer_id") REFERENCES "users"("id")
    ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "customer_saved_list_items" (
    "seq" SERIAL NOT NULL,
    "list_id" TEXT NOT NULL,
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
    "seller_name_ar" TEXT,
    "seller_name_en" TEXT,
    "added_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "customer_saved_list_items_pkey"
        PRIMARY KEY ("list_id", "product_id", "variant_id"),
    CONSTRAINT "customer_saved_list_items_quantity_check"
        CHECK ("quantity" BETWEEN 1 AND 99),
    CONSTRAINT "customer_saved_list_items_price_check"
        CHECK ("unit_price_at_add_yer" >= 0)
);
CREATE UNIQUE INDEX "customer_saved_list_items_seq_key"
    ON "customer_saved_list_items"("seq");
CREATE INDEX "customer_saved_list_items_customer_seq_idx"
    ON "customer_saved_list_items"("customer_id", "seq");
CREATE INDEX "customer_saved_list_items_product_idx"
    ON "customer_saved_list_items"("product_id");
CREATE INDEX "customer_saved_list_items_variant_idx"
    ON "customer_saved_list_items"("variant_id");
ALTER TABLE "customer_saved_list_items"
    ADD CONSTRAINT "customer_saved_list_items_list_id_fkey"
    FOREIGN KEY ("list_id") REFERENCES "customer_saved_lists"("id")
    ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "customer_saved_list_items"
    ADD CONSTRAINT "customer_saved_list_items_customer_id_fkey"
    FOREIGN KEY ("customer_id") REFERENCES "users"("id")
    ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "customer_saved_list_items"
    ADD CONSTRAINT "customer_saved_list_items_product_id_fkey"
    FOREIGN KEY ("product_id") REFERENCES "products"("id")
    ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "customer_saved_list_items"
    ADD CONSTRAINT "customer_saved_list_items_variant_product_fkey"
    FOREIGN KEY ("variant_id", "product_id")
    REFERENCES "product_variants"("id", "product_id")
    ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "customer_saved_list_items"
    ADD CONSTRAINT "customer_saved_list_items_seller_id_fkey"
    FOREIGN KEY ("seller_id") REFERENCES "sellers"("id")
    ON DELETE SET NULL ON UPDATE CASCADE;

CREATE TABLE "customer_saved_list_operations" (
    "id" TEXT NOT NULL,
    "seq" SERIAL NOT NULL,
    "customer_id" TEXT NOT NULL,
    "list_id_snapshot" TEXT,
    "action" TEXT NOT NULL,
    "idempotency_key" TEXT,
    "request_hash" TEXT NOT NULL,
    "result" JSONB NOT NULL DEFAULT '{}',
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "customer_saved_list_operations_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "customer_saved_list_operations_action_check"
        CHECK ("action" IN (
            'list_created', 'list_renamed', 'list_deleted',
            'item_added', 'item_updated', 'item_removed',
            'item_moved', 'item_copied',
            'cart_saved_for_later', 'list_added_to_cart'
        )),
    CONSTRAINT "customer_saved_list_operations_key_check"
        CHECK ("idempotency_key" IS NULL
            OR char_length("idempotency_key") BETWEEN 8 AND 128),
    CONSTRAINT "customer_saved_list_operations_hash_check"
        CHECK (char_length("request_hash") = 64),
    CONSTRAINT "customer_saved_list_operations_result_check"
        CHECK (jsonb_typeof("result") = 'object')
);
CREATE UNIQUE INDEX "customer_saved_list_operations_seq_key"
    ON "customer_saved_list_operations"("seq");
CREATE UNIQUE INDEX "customer_saved_list_operations_customer_key_key"
    ON "customer_saved_list_operations"("customer_id", "idempotency_key");
CREATE INDEX "customer_saved_list_operations_customer_seq_idx"
    ON "customer_saved_list_operations"("customer_id", "seq" DESC);
CREATE INDEX "customer_saved_list_operations_list_seq_idx"
    ON "customer_saved_list_operations"("list_id_snapshot", "seq" DESC);
ALTER TABLE "customer_saved_list_operations"
    ADD CONSTRAINT "customer_saved_list_operations_customer_id_fkey"
    FOREIGN KEY ("customer_id") REFERENCES "users"("id")
    ON DELETE RESTRICT ON UPDATE CASCADE;
