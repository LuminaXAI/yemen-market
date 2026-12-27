-- الدفعة 163: سجل محاولة تواصل السائق بالعميل
-- أثناء on_the_way/arrived. سجل إلحاقي بنتيجة
-- معلنة ومفتاح عدم تكرار؛ لا تغيير حالة أو مال،
-- والإشعار داخلي للإدارة والعميل فقط.
CREATE TABLE "shipment_contact_attempts" (
  "id" TEXT NOT NULL,
  "seq" SERIAL NOT NULL,
  "shipment_id" TEXT NOT NULL,
  "order_id" TEXT NOT NULL,
  "driver_user_id" TEXT NOT NULL,
  "outcome" TEXT NOT NULL,
  "idempotency_key" TEXT NOT NULL,
  "fingerprint" TEXT NOT NULL,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "shipment_contact_attempts_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "shipment_contact_attempts_outcome_valid"
    CHECK ("outcome" IN ('no_answer', 'busy', 'unreachable',
      'answered_coming', 'answered_delayed')),
  CONSTRAINT "shipment_contact_attempts_key_shape"
    CHECK (length(btrim("idempotency_key")) > 0
      AND length(btrim("fingerprint")) > 0)
);
CREATE UNIQUE INDEX "shipment_contact_attempts_seq_key"
  ON "shipment_contact_attempts" ("seq");
CREATE UNIQUE INDEX "shipment_contact_attempts_idempotency_key_key"
  ON "shipment_contact_attempts" ("idempotency_key");
CREATE INDEX "shipment_contact_attempts_shipment_seq_idx"
  ON "shipment_contact_attempts" ("shipment_id", "seq");
CREATE INDEX "shipment_contact_attempts_driver_created_idx"
  ON "shipment_contact_attempts" ("driver_user_id", "created_at");
CREATE INDEX "shipment_contact_attempts_order_idx"
  ON "shipment_contact_attempts" ("order_id");
ALTER TABLE "shipment_contact_attempts"
  ADD CONSTRAINT "shipment_contact_attempts_shipment_fk"
    FOREIGN KEY ("shipment_id") REFERENCES "shipments" ("id")
    ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "shipment_contact_attempts_order_fk"
    FOREIGN KEY ("order_id") REFERENCES "orders" ("id")
    ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "shipment_contact_attempts_driver_fk"
    FOREIGN KEY ("driver_user_id") REFERENCES "users" ("id")
    ON DELETE RESTRICT ON UPDATE CASCADE;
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
      'parcel_receipt_confirmed', 'contact_attempt_recorded')),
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
      OR ("action" = 'delivered' AND "from_status" = 'arrived'
        AND "to_status" = 'delivered')
      OR ("action" = 'order_cancelled'
        AND "from_status" = 'assigned'
        AND "to_status" = 'cancelled')
    );
