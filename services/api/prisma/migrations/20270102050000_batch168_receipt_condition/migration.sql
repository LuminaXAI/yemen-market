-- الدفعة 168: إعلان العميل حالة استلام طلبه
-- بعد التسليم (سليم/تالف/ناقص/خاطئ). غير السليم
-- ينشئ مهمة تشغيل للإدارة؛ لا نزاع أو استرداد
-- تلقائي ولا تغيير مال أو حالة.
ALTER TABLE "orders"
  ADD COLUMN "receipt_condition" TEXT,
  ADD COLUMN "receipt_condition_note" TEXT,
  ADD COLUMN "receipt_condition_at" TIMESTAMPTZ(6),
  ADD COLUMN "receipt_condition_shipment_id" TEXT,
  ADD COLUMN "receipt_condition_task_id" TEXT;
ALTER TABLE "orders"
  ADD CONSTRAINT "orders_receipt_condition_shape"
    CHECK (
      ("receipt_condition" IS NULL
        AND "receipt_condition_note" IS NULL
        AND "receipt_condition_at" IS NULL
        AND "receipt_condition_shipment_id" IS NULL
        AND "receipt_condition_task_id" IS NULL)
      OR ("receipt_condition" IN
            ('intact', 'damaged', 'missing_items', 'wrong_items')
        AND "receipt_condition_at" IS NOT NULL
        AND "receipt_condition_shipment_id" IS NOT NULL
        AND length(btrim("receipt_condition_shipment_id")) > 0
        AND ("receipt_condition_note" IS NULL
          OR (char_length(btrim("receipt_condition_note")) > 0
            AND char_length("receipt_condition_note") <= 500))
        AND (("receipt_condition" = 'intact'
              AND "receipt_condition_task_id" IS NULL)
          OR ("receipt_condition" <> 'intact'
              AND "receipt_condition_task_id" IS NOT NULL
              AND length(btrim("receipt_condition_task_id")) > 0)))
    );
CREATE INDEX IF NOT EXISTS
  "orders_receipt_condition_idx"
  ON "orders" ("receipt_condition_at");
ALTER TABLE "order_audit_log"
  DROP CONSTRAINT "order_audit_log_action_valid",
  ADD CONSTRAINT "order_audit_log_action_valid"
  CHECK ("action" IN ('created', 'status_changed', 'cancelled',
      'delivery_window_changed', 'delivery_window_missed',
      'delivery_note_changed', 'delivery_retry_requested',
      'meeting_point_updated', 'customer_ready_signaled',
      'wait_requested', 'address_corrected',
      'receipt_condition_reported'));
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
                  'receipt_condition_reported')
      AND "from_status" IS NOT NULL
      AND "from_status" = "to_status")
  );
