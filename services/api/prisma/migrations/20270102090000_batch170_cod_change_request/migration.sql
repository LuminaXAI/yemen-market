-- الدفعة 170: إعلان العميل النقد الذي سيدفعه
-- عند التسليم والباقي المطلوب؛ إعلان لا تحصيل ولا مال.
ALTER TABLE "orders"
  ADD COLUMN "cod_tendered_yer" INTEGER,
  ADD COLUMN "cod_change_yer" INTEGER,
  ADD COLUMN "cod_amount_due_snapshot_yer" INTEGER,
  ADD COLUMN "cod_change_requested_at" TIMESTAMPTZ(6),
  ADD COLUMN "cod_change_shipment_id" TEXT;
ALTER TABLE "orders"
  ADD CONSTRAINT "orders_cod_change_shape"
    CHECK (
      ("cod_tendered_yer" IS NULL
        AND "cod_change_yer" IS NULL
        AND "cod_amount_due_snapshot_yer" IS NULL
        AND "cod_change_requested_at" IS NULL
        AND "cod_change_shipment_id" IS NULL)
      OR ("cod_tendered_yer" > 0
        AND "cod_amount_due_snapshot_yer" > 0
        AND "cod_tendered_yer" >= "cod_amount_due_snapshot_yer"
        AND "cod_change_yer" =
          "cod_tendered_yer" - "cod_amount_due_snapshot_yer"
        AND "cod_change_yer" <= 10000000
        AND "cod_change_requested_at" IS NOT NULL
        AND ("cod_change_shipment_id" IS NULL
          OR length(btrim("cod_change_shipment_id")) > 0))
    );
CREATE INDEX IF NOT EXISTS
  "orders_cod_change_idx"
  ON "orders" ("cod_change_requested_at");
ALTER TABLE "order_audit_log"
  DROP CONSTRAINT "order_audit_log_action_valid",
  ADD CONSTRAINT "order_audit_log_action_valid"
  CHECK ("action" IN ('created', 'status_changed', 'cancelled',
      'delivery_window_changed', 'delivery_window_missed',
      'delivery_note_changed', 'delivery_retry_requested',
      'meeting_point_updated', 'customer_ready_signaled',
      'wait_requested', 'address_corrected',
      'receipt_condition_reported', 'cod_change_requested'));
ALTER TABLE "order_audit_log"
  DROP CONSTRAINT "order_audit_log_shape",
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
    OR
    ("action" IN ('delivery_window_changed',
                  'delivery_window_missed',
                  'delivery_note_changed',
                  'delivery_retry_requested',
                  'meeting_point_updated',
                  'customer_ready_signaled',
                  'wait_requested', 'address_corrected',
                  'receipt_condition_reported',
                  'cod_change_requested')
      AND "from_status" IS NOT NULL
      AND "from_status" = "to_status")
  );
