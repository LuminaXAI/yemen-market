-- الدفعة 172: إعلان السائق دقائق الوصول
-- المتوقعة أثناء الطريق؛ تقدير لا وعد ولا خرائط.
ALTER TABLE "shipments"
  ADD COLUMN "arrival_eta_minutes" INTEGER,
  ADD COLUMN "arrival_eta_updated_at" TIMESTAMPTZ(6),
  ADD COLUMN "arrival_eta_by_user_id" TEXT,
  ADD COLUMN "arrival_eta_count" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "shipments"
  ADD CONSTRAINT "shipments_arrival_eta_shape"
    CHECK (
      ("arrival_eta_minutes" IS NULL
        AND "arrival_eta_updated_at" IS NULL
        AND "arrival_eta_by_user_id" IS NULL
        AND "arrival_eta_count" = 0)
      OR ("arrival_eta_minutes" IN (5, 10, 15, 30, 45, 60)
        AND "arrival_eta_updated_at" IS NOT NULL
        AND "arrival_eta_by_user_id" IS NOT NULL
        AND length(btrim("arrival_eta_by_user_id")) > 0
        AND "arrival_eta_count" > 0)
    );
CREATE INDEX IF NOT EXISTS "shipments_arrival_eta_idx"
  ON "shipments" ("arrival_eta_updated_at");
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
      'arrival_eta_announced')),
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
      OR ("action" = 'delivered' AND "from_status" = 'arrived'
        AND "to_status" = 'delivered')
      OR ("action" = 'order_cancelled'
        AND "from_status" = 'assigned'
        AND "to_status" = 'cancelled')
    );
