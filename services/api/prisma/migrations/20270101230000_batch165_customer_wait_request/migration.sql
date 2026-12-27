-- الدفعة 165: طلب العميل مهلة انتظار قصيرة
-- (5/10/15 دقيقة) أثناء on_the_way/arrived.
-- طلب لا وعد ولا رسم ولا تغيير حالة، والبائع
-- لا يراه.
ALTER TABLE "orders"
  ADD COLUMN "wait_request_minutes" INTEGER,
  ADD COLUMN "wait_request_note" TEXT,
  ADD COLUMN "wait_request_updated_at" TIMESTAMPTZ(6),
  ADD COLUMN "wait_request_shipment_id" TEXT;
ALTER TABLE "orders"
  ADD CONSTRAINT "orders_wait_request_shape"
    CHECK (
      ("wait_request_minutes" IS NULL
        AND "wait_request_note" IS NULL
        AND "wait_request_updated_at" IS NULL
        AND "wait_request_shipment_id" IS NULL)
      OR ("wait_request_minutes" IN (5, 10, 15)
        AND "wait_request_updated_at" IS NOT NULL
        AND "wait_request_shipment_id" IS NOT NULL
        AND length(btrim("wait_request_shipment_id")) > 0
        AND ("wait_request_note" IS NULL
          OR (char_length(btrim("wait_request_note")) > 0
            AND char_length("wait_request_note") <= 300)))
    );
CREATE INDEX IF NOT EXISTS
  "orders_wait_request_idx"
  ON "orders" ("wait_request_updated_at");
ALTER TABLE "order_audit_log"
  DROP CONSTRAINT "order_audit_log_action_valid",
  ADD CONSTRAINT "order_audit_log_action_valid"
  CHECK ("action" IN ('created', 'status_changed', 'cancelled',
      'delivery_window_changed', 'delivery_window_missed',
      'delivery_note_changed', 'delivery_retry_requested',
      'meeting_point_updated', 'customer_ready_signaled',
      'wait_requested'));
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
                  'wait_requested')
      AND "from_status" IS NOT NULL
      AND "from_status" = "to_status")
  );
