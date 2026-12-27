-- الدفعة 154: تعديل العميل ملاحظة توصيل طلبه قبل
-- الإرسال. وقت آخر تعديل وقيد طول وفهرس حالة.
ALTER TABLE "orders"
  ADD COLUMN IF NOT EXISTS "delivery_note_updated_at"
  TIMESTAMPTZ(6);
ALTER TABLE "orders"
  DROP CONSTRAINT IF EXISTS "orders_delivery_note_length";
ALTER TABLE "orders"
  ADD CONSTRAINT "orders_delivery_note_length"
  CHECK ("notes" IS NULL OR char_length("notes") <= 500);
CREATE INDEX IF NOT EXISTS
  "orders_customer_status_created_idx"
  ON "orders" ("customer_id", "status", "created_at" DESC);
ALTER TABLE "order_audit_log"
  DROP CONSTRAINT "order_audit_log_action_valid",
  ADD CONSTRAINT "order_audit_log_action_valid"
  CHECK ("action" IN ('created', 'status_changed', 'cancelled',
      'delivery_window_changed', 'delivery_window_missed',
      'delivery_note_changed'));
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
                  'delivery_note_changed')
      AND "from_status" IS NOT NULL
      AND "from_status" = "to_status")
  );
