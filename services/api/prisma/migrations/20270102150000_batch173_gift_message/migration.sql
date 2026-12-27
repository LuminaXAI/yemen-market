-- الدفعة 173: رسالة هدية العميل وطلب إخفاء
-- الأسعار عن المستلم قبل التعبئة؛ لا تغيير سعر.
ALTER TABLE "orders"
  ADD COLUMN "gift_message" TEXT,
  ADD COLUMN "gift_hide_prices" BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN "gift_message_updated_at" TIMESTAMPTZ(6);
ALTER TABLE "orders"
  ADD CONSTRAINT "orders_gift_message_shape"
    CHECK (
      ("gift_message" IS NULL
        AND "gift_hide_prices" = FALSE
        AND "gift_message_updated_at" IS NULL)
      OR (("gift_message" IS NOT NULL
            AND length(btrim("gift_message")) BETWEEN 1 AND 300)
          OR "gift_hide_prices" = TRUE)
        AND "gift_message_updated_at" IS NOT NULL
    );
CREATE INDEX IF NOT EXISTS "orders_gift_message_idx"
  ON "orders" ("gift_message_updated_at");
ALTER TABLE "order_audit_log"
  DROP CONSTRAINT "order_audit_log_action_valid",
  ADD CONSTRAINT "order_audit_log_action_valid"
  CHECK ("action" IN ('created', 'status_changed', 'cancelled',
      'delivery_window_changed', 'delivery_window_missed',
      'delivery_note_changed', 'delivery_retry_requested',
      'meeting_point_updated', 'customer_ready_signaled',
      'wait_requested', 'address_corrected',
      'receipt_condition_reported', 'cod_change_requested',
      'gift_message_updated'));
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
                  'cod_change_requested',
                  'gift_message_updated')
      AND "from_status" IS NOT NULL
      AND "from_status" = "to_status")
  );
