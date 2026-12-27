-- الدفعة 158: تفضيل عميل لإعادة محاولة التوصيل
-- بعد تعذر التسليم. تفضيل وملاحظة ووقت وقيد شكل
-- وفهرس، وفعل تدقيق طلب جديد. تفضيل لا وعد موعد
-- ولا تغيير حالة شحنة أو طلب أو رسم.
ALTER TABLE "orders"
  ADD COLUMN "delivery_retry_preference" TEXT,
  ADD COLUMN "delivery_retry_note" TEXT,
  ADD COLUMN "delivery_retry_updated_at" TIMESTAMPTZ(6);
ALTER TABLE "orders"
  ADD CONSTRAINT "orders_delivery_retry_shape"
    CHECK (
      ("delivery_retry_preference" IS NULL
        AND "delivery_retry_note" IS NULL
        AND "delivery_retry_updated_at" IS NULL)
      OR ("delivery_retry_preference" IN
            ('as_soon_as_possible', 'tomorrow',
             'contact_me_first')
        AND "delivery_retry_updated_at" IS NOT NULL
        AND ("delivery_retry_note" IS NULL
          OR char_length("delivery_retry_note") <= 500))
    );
CREATE INDEX IF NOT EXISTS
  "orders_delivery_retry_idx"
  ON "orders" ("delivery_retry_preference",
               "delivery_retry_updated_at");
ALTER TABLE "order_audit_log"
  DROP CONSTRAINT "order_audit_log_action_valid",
  ADD CONSTRAINT "order_audit_log_action_valid"
  CHECK ("action" IN ('created', 'status_changed', 'cancelled',
      'delivery_window_changed', 'delivery_window_missed',
      'delivery_note_changed', 'delivery_retry_requested'));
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
                  'delivery_retry_requested')
      AND "from_status" IS NOT NULL
      AND "from_status" = "to_status")
  );
