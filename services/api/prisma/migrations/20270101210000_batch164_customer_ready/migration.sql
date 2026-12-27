-- الدفعة 164: إشارة جاهزية العميل للقاء أثناء
-- خروج الشحنة (on_the_way/arrived). إشارة تشغيل
-- للسائق والإدارة؛ لا تغيير حالة أو رسم، والبائع
-- لا يراها.
ALTER TABLE "orders"
  ADD COLUMN "customer_ready_at" TIMESTAMPTZ(6),
  ADD COLUMN "customer_ready_shipment_id" TEXT;
ALTER TABLE "orders"
  ADD CONSTRAINT "orders_customer_ready_shape"
    CHECK (
      ("customer_ready_at" IS NULL
        AND "customer_ready_shipment_id" IS NULL)
      OR ("customer_ready_at" IS NOT NULL
        AND "customer_ready_shipment_id" IS NOT NULL
        AND length(btrim("customer_ready_shipment_id")) > 0)
    );
CREATE INDEX IF NOT EXISTS
  "orders_customer_ready_idx"
  ON "orders" ("customer_ready_at");
ALTER TABLE "order_audit_log"
  DROP CONSTRAINT "order_audit_log_action_valid",
  ADD CONSTRAINT "order_audit_log_action_valid"
  CHECK ("action" IN ('created', 'status_changed', 'cancelled',
      'delivery_window_changed', 'delivery_window_missed',
      'delivery_note_changed', 'delivery_retry_requested',
      'meeting_point_updated', 'customer_ready_signaled'));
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
                  'customer_ready_signaled')
      AND "from_status" IS NOT NULL
      AND "from_status" = "to_status")
  );
