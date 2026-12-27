-- الدفعة 177: تقييم العميل للسائق بعد التسليم.
ALTER TABLE "shipments"
  ADD COLUMN "driver_rating" INTEGER,
  ADD COLUMN "driver_rating_tags" TEXT,
  ADD COLUMN "driver_rating_at" TIMESTAMPTZ(6),
  ADD COLUMN "driver_rating_by_customer_id" TEXT,
  ADD COLUMN "driver_rating_count" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "shipments"
  ADD CONSTRAINT "shipments_driver_rating_shape"
    CHECK (
      ("driver_rating" IS NULL
        AND "driver_rating_tags" IS NULL
        AND "driver_rating_at" IS NULL
        AND "driver_rating_by_customer_id" IS NULL
        AND "driver_rating_count" = 0)
      OR ("driver_rating" BETWEEN 1 AND 5
        AND "driver_rating_at" IS NOT NULL
        AND "driver_rating_by_customer_id" IS NOT NULL
        AND length(btrim("driver_rating_by_customer_id")) > 0
        AND "driver_rating_count" > 0
        AND ("driver_rating_tags" IS NULL
          OR "driver_rating_tags" ~
            '^(punctual|polite|careful|clear_communication)(,(punctual|polite|careful|clear_communication))*$'))
    );
CREATE INDEX IF NOT EXISTS "shipments_driver_rating_idx"
  ON "shipments" ("driver_user_id", "driver_rating_at");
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
      'parcel_receipt_confirmed', 'contact_attempt_recorded',
      'arrival_eta_announced', 'driver_rated')),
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
      OR ("action" = 'contact_attempt_recorded'
        AND "from_status" = "to_status"
        AND "to_status" IN ('on_the_way', 'arrived'))
      OR ("action" = 'arrival_eta_announced'
        AND "from_status" = 'on_the_way'
        AND "to_status" = 'on_the_way')
      OR ("action" = 'driver_rated'
        AND "from_status" = 'delivered'
        AND "to_status" = 'delivered')
      OR ("action" = 'delivered' AND "from_status" = 'arrived'
        AND "to_status" = 'delivered')
      OR ("action" = 'order_cancelled'
        AND "from_status" = 'assigned'
        AND "to_status" = 'cancelled')
    );
