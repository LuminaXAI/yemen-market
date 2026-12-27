-- الدفعة 166: تصحيح العميل عنوان توصيل طلبه
-- داخل المحافظة والمديرية نفسيهما قبل الاستلام.
-- لا تغيير رسم أو حالة؛ تدقيق بلا نص عنوان.
ALTER TABLE "orders"
  ADD COLUMN "address_correction_count" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "address_correction_updated_at" TIMESTAMPTZ(6),
  ADD COLUMN "address_correction_landmark" TEXT;
ALTER TABLE "orders"
  ADD CONSTRAINT "orders_address_correction_shape"
    CHECK (
      ("address_correction_count" = 0
        AND "address_correction_updated_at" IS NULL)
      OR ("address_correction_count" > 0
        AND "address_correction_updated_at" IS NOT NULL)
    );
CREATE INDEX IF NOT EXISTS
  "orders_address_correction_idx"
  ON "orders" ("address_correction_updated_at");
ALTER TABLE "order_audit_log"
  DROP CONSTRAINT "order_audit_log_action_valid",
  ADD CONSTRAINT "order_audit_log_action_valid"
  CHECK ("action" IN ('created', 'status_changed', 'cancelled',
      'delivery_window_changed', 'delivery_window_missed',
      'delivery_note_changed', 'delivery_retry_requested',
      'meeting_point_updated', 'customer_ready_signaled',
      'wait_requested', 'address_corrected'));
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
                  'wait_requested', 'address_corrected')
      AND "from_status" IS NOT NULL
      AND "from_status" = "to_status")
  );
