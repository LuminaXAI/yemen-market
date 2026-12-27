-- الدفعة 161: تأكيد استلام السائق الطرود بعددها
-- مقابل مجموع تسليمات البائعين (159) قبل الاستلام.
-- اختلاف العدد ينشئ مهمة تشغيل؛ لا تغيير حالة
-- شحنة أو طلب أو مخزون أو مال.
ALTER TABLE "shipments"
  ADD COLUMN "parcel_received_at" TIMESTAMPTZ(6),
  ADD COLUMN "parcel_received_by_user_id" TEXT,
  ADD COLUMN "parcel_received_count" INTEGER,
  ADD COLUMN "parcel_expected_count" INTEGER;
ALTER TABLE "shipments"
  ADD CONSTRAINT "shipments_parcel_receipt_shape"
    CHECK (
      ("parcel_received_at" IS NULL
        AND "parcel_received_by_user_id" IS NULL
        AND "parcel_received_count" IS NULL
        AND "parcel_expected_count" IS NULL)
      OR ("parcel_received_at" IS NOT NULL
        AND "parcel_received_by_user_id" IS NOT NULL
        AND length(btrim("parcel_received_by_user_id")) > 0
        AND "parcel_received_count" BETWEEN 1 AND 10000
        AND "parcel_expected_count" BETWEEN 1 AND 10000)
    );
CREATE INDEX IF NOT EXISTS
  "shipments_driver_parcel_receipt_idx"
  ON "shipments" ("driver_user_id", "parcel_received_at");
ALTER TABLE "shipment_audit_log"
  DROP CONSTRAINT "shipment_audit_log_action_valid",
  DROP CONSTRAINT "shipment_audit_log_shape";
ALTER TABLE "shipment_audit_log"
  ADD CONSTRAINT "shipment_audit_log_action_valid"
    CHECK ("action" IN ('assigned', 'assignment_accepted',
      'assignment_rejected', 'status_changed', 'cod_full',
      'cod_partial', 'cod_refused', 'delivery_otp_failed',
      'delivery_otp_regenerated', 'delivered', 'cod_settled',
      'order_cancelled', 'issue_reported',
      'parcel_receipt_confirmed')),
  ADD CONSTRAINT "shipment_audit_log_shape"
    CHECK (
      ("action" = 'assigned' AND "from_status" IS NULL
        AND "to_status" = 'assigned')
      OR ("action" IN ('assignment_accepted',
          'assignment_rejected')
        AND "from_status" = 'assigned'
        AND "to_status" = 'assigned')
      OR ("action" = 'status_changed'
        AND "from_status" IS NOT NULL
        AND "from_status" <> "to_status"
        AND "to_status" <> 'cancelled')
      OR ("action" IN ('cod_full', 'cod_partial', 'cod_refused')
        AND "from_status" = "to_status"
        AND "to_status" IN ('picked_up', 'on_the_way', 'arrived',
          'delivered'))
      OR ("action" IN ('delivery_otp_failed',
          'delivery_otp_regenerated', 'cod_settled')
        AND "from_status" IS NOT NULL
        AND "from_status" = "to_status")
      OR ("action" = 'issue_reported'
        AND "from_status" IS NOT NULL
        AND "from_status" = "to_status"
        AND "to_status" IN ('assigned', 'picked_up',
          'on_the_way', 'arrived', 'delivery_failed'))
      OR ("action" = 'parcel_receipt_confirmed'
        AND "from_status" = 'assigned'
        AND "to_status" = 'assigned')
      OR ("action" = 'delivered' AND "from_status" = 'arrived'
        AND "to_status" = 'delivered')
      OR ("action" = 'order_cancelled'
        AND "from_status" = 'assigned'
        AND "to_status" = 'cancelled')
    );
