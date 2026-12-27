-- DB-6: التوصيل وCOD والإشعارات في PostgreSQL.
-- shipments/shipment_audit_log/cod_collections/cod_settlements/notifications
-- بعلاقات حقيقية إلى طلبات DB-5 والمستخدمين، وشحنة نشطة واحدة للطلب،
-- ودفترا تحصيل وتسوية صريحان، وإشعارات داخلية بلا FCM/SMS حقيقي.
-- رمز تسليم العميل بصمة + نص مشفّر AES-GCM بمفتاح خارج القاعدة،
-- لا نص صريح في القاعدة أبداً. المزوّد يدوي داخلي خلف Delivery Adapter
-- وMock الخارجي موسوم demo — لا شركة حقيقية مدّعاة.

-- CreateTable
CREATE TABLE "shipments" (
    "id" TEXT NOT NULL,
    "seq" SERIAL NOT NULL,
    "order_id" TEXT NOT NULL,
    "order_number" TEXT NOT NULL,
    "provider_code" TEXT NOT NULL,
    "provider_ref" TEXT,
    "is_demo_provider" BOOLEAN NOT NULL DEFAULT false,
    "driver_user_id" TEXT NOT NULL,
    "assignment_status" TEXT NOT NULL DEFAULT 'pending',
    "assignment_note" TEXT,
    "rejection_reason" TEXT,
    "status" TEXT NOT NULL DEFAULT 'assigned',
    "status_timestamps" JSONB NOT NULL DEFAULT '{}',
    "failure_reason" TEXT,
    "proof_photo_key" TEXT,
    "signature_key" TEXT,
    "proof_is_demo" BOOLEAN,
    "delivery_proof_method" TEXT,
    "delivery_proof_note" TEXT,
    "delivery_otp_hash" TEXT NOT NULL,
    "delivery_otp_ciphertext" TEXT NOT NULL,
    "delivery_otp_attempts" INTEGER NOT NULL DEFAULT 0,
    "delivery_otp_max_attempts" INTEGER NOT NULL DEFAULT 5,
    "delivery_otp_verified_at" TIMESTAMPTZ(6),
    "cod_due_yer" INTEGER NOT NULL,
    "cod_collected_yer" INTEGER NOT NULL DEFAULT 0,
    "cod_settled_yer" INTEGER NOT NULL DEFAULT 0,
    "cod_settlement_status" TEXT NOT NULL DEFAULT 'pending',
    "cod_shortfall_reason" TEXT,
    "currency" CHAR(3) NOT NULL DEFAULT 'YER',
    "version" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,

    CONSTRAINT "shipments_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "shipment_audit_log" (
    "id" TEXT NOT NULL,
    "seq" SERIAL NOT NULL,
    "shipment_id" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "actor_user_id" TEXT,
    "actor_role" TEXT,
    "from_status" TEXT,
    "to_status" TEXT NOT NULL,
    "reason" TEXT,
    "at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "shipment_audit_log_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "cod_collections" (
    "id" TEXT NOT NULL,
    "seq" SERIAL NOT NULL,
    "shipment_id" TEXT NOT NULL,
    "order_id" TEXT NOT NULL,
    "driver_user_id" TEXT NOT NULL,
    "outcome" TEXT NOT NULL,
    "amount_yer" INTEGER NOT NULL,
    "currency" CHAR(3) NOT NULL DEFAULT 'YER',
    "reason" TEXT,
    "recorded_by_user_id" TEXT NOT NULL,
    "recorded_by_role" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "cod_collections_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "cod_settlements" (
    "id" TEXT NOT NULL,
    "seq" SERIAL NOT NULL,
    "shipment_id" TEXT NOT NULL,
    "order_id" TEXT NOT NULL,
    "driver_user_id" TEXT NOT NULL,
    "amount_yer" INTEGER NOT NULL,
    "currency" CHAR(3) NOT NULL DEFAULT 'YER',
    "note" TEXT,
    "recorded_by_user_id" TEXT NOT NULL,
    "recorded_by_role" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "cod_settlements_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "notifications" (
    "id" TEXT NOT NULL,
    "seq" SERIAL NOT NULL,
    "user_id" TEXT NOT NULL,
    "role" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "title_ar" TEXT NOT NULL,
    "title_en" TEXT NOT NULL,
    "order_id" TEXT,
    "order_number" TEXT,
    "shipment_id" TEXT,
    "channel" TEXT NOT NULL DEFAULT 'in_app',
    "fcm_status" TEXT NOT NULL DEFAULT 'not_configured',
    "dedupe_key" TEXT,
    "read_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "notifications_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "shipments_seq_key" ON "shipments"("seq");

-- CreateIndex
CREATE INDEX "shipments_order_id_seq_idx" ON "shipments"("order_id", "seq");

-- CreateIndex
CREATE INDEX "shipments_driver_user_id_status_idx" ON "shipments"("driver_user_id", "status");

-- CreateIndex
CREATE INDEX "shipments_driver_user_id_created_at_idx" ON "shipments"("driver_user_id", "created_at" DESC);

-- CreateIndex
CREATE INDEX "shipments_status_created_at_idx" ON "shipments"("status", "created_at");

-- CreateIndex
CREATE INDEX "shipments_provider_code_idx" ON "shipments"("provider_code");

-- CreateIndex
CREATE UNIQUE INDEX "shipment_audit_log_seq_key" ON "shipment_audit_log"("seq");

-- CreateIndex
CREATE INDEX "shipment_audit_log_shipment_id_seq_idx" ON "shipment_audit_log"("shipment_id", "seq");

-- CreateIndex
CREATE INDEX "shipment_audit_log_action_at_idx" ON "shipment_audit_log"("action", "at");

-- CreateIndex
CREATE UNIQUE INDEX "cod_collections_seq_key" ON "cod_collections"("seq");

-- CreateIndex
CREATE INDEX "cod_collections_shipment_id_seq_idx" ON "cod_collections"("shipment_id", "seq");

-- CreateIndex
CREATE INDEX "cod_collections_order_id_seq_idx" ON "cod_collections"("order_id", "seq");

-- CreateIndex
CREATE INDEX "cod_collections_driver_user_id_created_at_idx" ON "cod_collections"("driver_user_id", "created_at");

-- CreateIndex
CREATE INDEX "cod_collections_created_at_idx" ON "cod_collections"("created_at");

-- CreateIndex
CREATE UNIQUE INDEX "cod_settlements_seq_key" ON "cod_settlements"("seq");

-- CreateIndex
CREATE INDEX "cod_settlements_shipment_id_seq_idx" ON "cod_settlements"("shipment_id", "seq");

-- CreateIndex
CREATE INDEX "cod_settlements_order_id_seq_idx" ON "cod_settlements"("order_id", "seq");

-- CreateIndex
CREATE INDEX "cod_settlements_driver_user_id_created_at_idx" ON "cod_settlements"("driver_user_id", "created_at");

-- CreateIndex
CREATE INDEX "cod_settlements_created_at_idx" ON "cod_settlements"("created_at");

-- CreateIndex
CREATE UNIQUE INDEX "notifications_seq_key" ON "notifications"("seq");

-- CreateIndex
CREATE UNIQUE INDEX "notifications_dedupe_key_key" ON "notifications"("dedupe_key");

-- CreateIndex
CREATE INDEX "notifications_user_id_read_at_created_at_idx" ON "notifications"("user_id", "read_at", "created_at" DESC);

-- CreateIndex
CREATE INDEX "notifications_user_id_seq_idx" ON "notifications"("user_id", "seq" DESC);

-- CreateIndex
CREATE INDEX "notifications_order_id_idx" ON "notifications"("order_id");

-- CreateIndex
CREATE INDEX "notifications_shipment_id_idx" ON "notifications"("shipment_id");

-- CreateIndex
CREATE INDEX "notifications_type_created_at_idx" ON "notifications"("type", "created_at");

-- AddForeignKey
ALTER TABLE "shipments" ADD CONSTRAINT "shipments_order_id_fkey" FOREIGN KEY ("order_id") REFERENCES "orders"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "shipments" ADD CONSTRAINT "shipments_driver_user_id_fkey" FOREIGN KEY ("driver_user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "shipment_audit_log" ADD CONSTRAINT "shipment_audit_log_shipment_id_fkey" FOREIGN KEY ("shipment_id") REFERENCES "shipments"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cod_collections" ADD CONSTRAINT "cod_collections_shipment_id_fkey" FOREIGN KEY ("shipment_id") REFERENCES "shipments"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cod_collections" ADD CONSTRAINT "cod_collections_order_id_fkey" FOREIGN KEY ("order_id") REFERENCES "orders"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cod_collections" ADD CONSTRAINT "cod_collections_driver_user_id_fkey" FOREIGN KEY ("driver_user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cod_collections" ADD CONSTRAINT "cod_collections_recorded_by_user_id_fkey" FOREIGN KEY ("recorded_by_user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cod_settlements" ADD CONSTRAINT "cod_settlements_shipment_id_fkey" FOREIGN KEY ("shipment_id") REFERENCES "shipments"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cod_settlements" ADD CONSTRAINT "cod_settlements_order_id_fkey" FOREIGN KEY ("order_id") REFERENCES "orders"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cod_settlements" ADD CONSTRAINT "cod_settlements_driver_user_id_fkey" FOREIGN KEY ("driver_user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "cod_settlements" ADD CONSTRAINT "cod_settlements_recorded_by_user_id_fkey" FOREIGN KEY ("recorded_by_user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_order_id_fkey" FOREIGN KEY ("order_id") REFERENCES "orders"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "notifications" ADD CONSTRAINT "notifications_shipment_id_fkey" FOREIGN KEY ("shipment_id") REFERENCES "shipments"("id") ON DELETE SET NULL ON UPDATE CASCADE;


-- شحنة نشطة واحدة لكل طلب: المرفوضة والمسلّمة والمُعادة لا تحجز الطلب،
-- فيجوز تعيين بديل بعد الرفض/الإعادة كما في عقد API الحالي.
CREATE UNIQUE INDEX "shipments_one_active_per_order_key"
  ON "shipments" ("order_id")
  WHERE "assignment_status" <> 'rejected'
    AND "status" NOT IN ('delivered', 'returned');

-- مفاتيح مركبة تفرض أن دفتر التحصيل/التسوية والإشعار يشيرون إلى
-- الشحنة وطلبها وسائقها أنفسهم، لا إلى صفوف متطابقة المعرّفات جزئياً.
CREATE UNIQUE INDEX "shipments_id_order_id_key"
  ON "shipments" ("id", "order_id");
CREATE UNIQUE INDEX "shipments_id_order_driver_key"
  ON "shipments" ("id", "order_id", "driver_user_id");
ALTER TABLE "cod_collections"
  ADD CONSTRAINT "cod_collections_shipment_order_driver_fkey"
  FOREIGN KEY ("shipment_id", "order_id", "driver_user_id")
  REFERENCES "shipments" ("id", "order_id", "driver_user_id")
  ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "cod_settlements"
  ADD CONSTRAINT "cod_settlements_shipment_order_driver_fkey"
  FOREIGN KEY ("shipment_id", "order_id", "driver_user_id")
  REFERENCES "shipments" ("id", "order_id", "driver_user_id")
  ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "notifications"
  ADD CONSTRAINT "notifications_shipment_order_fkey"
  FOREIGN KEY ("shipment_id", "order_id")
  REFERENCES "shipments" ("id", "order_id")
  ON DELETE SET NULL ON UPDATE CASCADE;

-- قيود فحص: حالات ومبالغ وأشكال ضمن عقد API حرفياً.
ALTER TABLE "shipments"
  ADD CONSTRAINT "shipments_assignment_status_valid"
    CHECK ("assignment_status" IN ('pending', 'accepted', 'rejected')),
  ADD CONSTRAINT "shipments_status_valid"
    CHECK ("status" IN ('assigned', 'picked_up', 'on_the_way', 'arrived',
      'delivered', 'delivery_failed', 'returned')),
  ADD CONSTRAINT "shipments_assignment_shape"
    CHECK (
      ("assignment_status" = 'pending' AND "status" = 'assigned'
        AND "rejection_reason" IS NULL)
      OR ("assignment_status" = 'accepted' AND "rejection_reason" IS NULL)
      OR ("assignment_status" = 'rejected' AND "status" = 'assigned'
        AND "rejection_reason" IS NOT NULL
        AND length(btrim("rejection_reason")) >= 3)
    ),
  ADD CONSTRAINT "shipments_order_number_pattern"
    CHECK ("order_number" ~ '^YM-[0-9]{8}-[0-9]{4,}$'),
  ADD CONSTRAINT "shipments_provider_shape"
    CHECK (
      length(btrim("provider_code")) >= 3
      AND NOT ("provider_code" = 'manual' AND "is_demo_provider")
      AND NOT ("provider_code" = 'mock-external-demo'
        AND NOT "is_demo_provider")
    ),
  ADD CONSTRAINT "shipments_status_timestamps_object"
    CHECK (jsonb_typeof("status_timestamps") = 'object'),
  ADD CONSTRAINT "shipments_failure_shape"
    CHECK (
      "status" NOT IN ('delivery_failed', 'returned')
      OR ("failure_reason" IS NOT NULL
        AND length(btrim("failure_reason")) >= 3)
    ),
  ADD CONSTRAINT "shipments_proof_key_shape"
    CHECK (
      ("proof_photo_key" IS NULL
        OR "proof_photo_key" ~ '^[A-Za-z0-9][A-Za-z0-9/_.-]*$')
      AND ("signature_key" IS NULL
        OR "signature_key" ~ '^[A-Za-z0-9][A-Za-z0-9/_.-]*$')
      AND (
        (("proof_photo_key" IS NOT NULL OR "signature_key" IS NOT NULL)
          AND "proof_is_demo" IS TRUE)
        OR (("proof_photo_key" IS NULL AND "signature_key" IS NULL)
          AND "proof_is_demo" IS NULL)
      )
    ),
  ADD CONSTRAINT "shipments_delivery_proof_shape"
    CHECK (
      ("status" = 'delivered'
        AND "delivery_proof_method" IN ('otp', 'admin_confirmation')
        AND ("delivery_proof_method" <> 'otp'
          OR "delivery_otp_verified_at" IS NOT NULL)
        AND ("delivery_proof_method" <> 'admin_confirmation'
          OR ("delivery_proof_note" IS NOT NULL
            AND length(btrim("delivery_proof_note")) >= 3)))
      OR ("status" <> 'delivered' AND "delivery_proof_method" IS NULL)
    ),
  ADD CONSTRAINT "shipments_delivery_otp_shape"
    CHECK (
      "delivery_otp_hash" ~ '^[0-9a-f]{64}$'
      AND "delivery_otp_ciphertext" ~ '^v1\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$'
      AND "delivery_otp_max_attempts" > 0
      AND "delivery_otp_attempts" >= 0
      AND "delivery_otp_attempts" <= "delivery_otp_max_attempts"
    ),
  ADD CONSTRAINT "shipments_cod_amounts_consistent"
    CHECK (
      "cod_due_yer" >= 0
      AND "cod_collected_yer" >= 0
      AND "cod_collected_yer" <= "cod_due_yer"
      AND "cod_settled_yer" >= 0
      AND "cod_settled_yer" <= "cod_collected_yer"
      AND "currency" = 'YER'
      AND "version" >= 0
    ),
  ADD CONSTRAINT "shipments_cod_status_consistent"
    CHECK (
      ("cod_settlement_status" = 'pending'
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
    ),
  ADD CONSTRAINT "shipments_timestamps_ordered"
    CHECK ("updated_at" >= "created_at");

ALTER TABLE "shipment_audit_log"
  ADD CONSTRAINT "shipment_audit_log_action_valid"
    CHECK ("action" IN ('assigned', 'assignment_accepted',
      'assignment_rejected', 'status_changed', 'cod_full', 'cod_partial',
      'cod_refused', 'delivery_otp_failed', 'delivery_otp_regenerated',
      'delivered', 'cod_settled')),
  ADD CONSTRAINT "shipment_audit_log_statuses_valid"
    CHECK (
      "to_status" IN ('assigned', 'picked_up', 'on_the_way', 'arrived',
        'delivered', 'delivery_failed', 'returned')
      AND ("from_status" IS NULL OR "from_status" IN
        ('assigned', 'picked_up', 'on_the_way', 'arrived', 'delivered',
         'delivery_failed', 'returned'))
    ),
  ADD CONSTRAINT "shipment_audit_log_shape"
    CHECK (
      ("action" = 'assigned' AND "from_status" IS NULL
        AND "to_status" = 'assigned')
      OR ("action" IN ('assignment_accepted', 'assignment_rejected')
        AND "from_status" = 'assigned' AND "to_status" = 'assigned')
      OR ("action" = 'status_changed' AND "from_status" IS NOT NULL
        AND "from_status" <> "to_status")
      OR ("action" IN ('cod_full', 'cod_partial', 'cod_refused')
        AND "from_status" = "to_status"
        AND "to_status" IN ('picked_up', 'on_the_way', 'arrived'))
      OR ("action" IN ('delivery_otp_failed', 'delivery_otp_regenerated',
          'cod_settled')
        AND "from_status" IS NOT NULL AND "from_status" = "to_status")
      OR ("action" = 'delivered' AND "from_status" = 'arrived'
        AND "to_status" = 'delivered')
    );

ALTER TABLE "cod_collections"
  ADD CONSTRAINT "cod_collections_outcome_amount_shape"
    CHECK (
      ("outcome" = 'full' AND "amount_yer" > 0)
      OR ("outcome" = 'partial' AND "amount_yer" > 0
        AND "reason" IS NOT NULL AND length(btrim("reason")) >= 3)
      OR ("outcome" = 'refused' AND "amount_yer" = 0
        AND "reason" IS NOT NULL AND length(btrim("reason")) >= 3)
    ),
  ADD CONSTRAINT "cod_collections_currency_yer"
    CHECK ("currency" = 'YER'),
  ADD CONSTRAINT "cod_collections_recorder_role_valid"
    CHECK ("recorded_by_role" IN ('driver', 'admin'));

ALTER TABLE "cod_settlements"
  ADD CONSTRAINT "cod_settlements_amount_positive"
    CHECK ("amount_yer" > 0),
  ADD CONSTRAINT "cod_settlements_currency_yer"
    CHECK ("currency" = 'YER'),
  ADD CONSTRAINT "cod_settlements_recorder_role_valid"
    CHECK ("recorded_by_role" = 'admin');

ALTER TABLE "notifications"
  ADD CONSTRAINT "notifications_role_valid"
    CHECK ("role" IN ('customer', 'seller', 'admin', 'driver')),
  ADD CONSTRAINT "notifications_type_nonempty"
    CHECK (length(btrim("type")) >= 3),
  ADD CONSTRAINT "notifications_titles_nonempty"
    CHECK (length(btrim("title_ar")) >= 3
      AND length(btrim("title_en")) >= 3),
  ADD CONSTRAINT "notifications_channel_fcm_shape"
    CHECK ("channel" = 'in_app' AND "fcm_status" = 'not_configured'),
  ADD CONSTRAINT "notifications_order_number_pattern"
    CHECK ("order_number" IS NULL
      OR "order_number" ~ '^YM-[0-9]{8}-[0-9]{4,}$'),
  ADD CONSTRAINT "notifications_shipment_order_shape"
    CHECK ("shipment_id" IS NULL OR "order_id" IS NOT NULL),
  ADD CONSTRAINT "notifications_dedupe_shape"
    CHECK ("dedupe_key" IS NULL OR length(btrim("dedupe_key")) >= 8),
  ADD CONSTRAINT "notifications_read_after_created"
    CHECK ("read_at" IS NULL OR "read_at" >= "created_at");
