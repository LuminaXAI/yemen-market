-- الدفعة 162: نقطة لقاء العميل أثناء خروج الشحنة
-- (on_the_way/arrived). إرشاد للسائق والإدارة؛
-- لا تغيير عنوان أو رسم أو حالة، والبائع لا يراها.
ALTER TABLE "orders"
  ADD COLUMN "meeting_point_note" TEXT,
  ADD COLUMN "meeting_point_updated_at" TIMESTAMPTZ(6);
ALTER TABLE "orders"
  ADD CONSTRAINT "orders_meeting_point_shape"
    CHECK (
      ("meeting_point_note" IS NULL
        AND "meeting_point_updated_at" IS NULL)
      OR ("meeting_point_updated_at" IS NOT NULL
        AND ("meeting_point_note" IS NULL
          OR (char_length(btrim("meeting_point_note")) > 0
            AND char_length("meeting_point_note") <= 300)))
    );
CREATE INDEX IF NOT EXISTS
  "orders_meeting_point_idx"
  ON "orders" ("meeting_point_updated_at");
ALTER TABLE "order_audit_log"
  DROP CONSTRAINT "order_audit_log_action_valid",
  ADD CONSTRAINT "order_audit_log_action_valid"
  CHECK ("action" IN ('created', 'status_changed', 'cancelled',
      'delivery_window_changed', 'delivery_window_missed',
      'delivery_note_changed', 'delivery_retry_requested',
      'meeting_point_updated'));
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
                  'meeting_point_updated')
      AND "from_status" IS NOT NULL
      AND "from_status" = "to_status")
  );
