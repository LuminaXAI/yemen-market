-- الدفعة 176: قناة تواصل العميل المفضلة للتوصيل.
ALTER TABLE "orders"
  ADD COLUMN "contact_channel_preference" TEXT,
  ADD COLUMN "contact_channel_preference_updated_at" TIMESTAMPTZ(6);
ALTER TABLE "orders"
  ADD CONSTRAINT "orders_contact_channel_preference_shape"
    CHECK (
      ("contact_channel_preference" IS NULL
        AND "contact_channel_preference_updated_at" IS NULL)
      OR ("contact_channel_preference" IN
            ('phone_call', 'whatsapp', 'sms', 'in_app_only')
          AND "contact_channel_preference_updated_at" IS NOT NULL)
    );
ALTER TABLE "order_audit_log"
  DROP CONSTRAINT "order_audit_log_action_valid",
  ADD CONSTRAINT "order_audit_log_action_valid"
  CHECK ("action" IN ('created', 'status_changed', 'cancelled',
      'delivery_window_changed', 'delivery_window_missed',
      'delivery_note_changed', 'delivery_retry_requested',
      'meeting_point_updated', 'customer_ready_signaled',
      'wait_requested', 'address_corrected',
      'receipt_condition_reported', 'cod_change_requested',
      'gift_message_updated', 'substitution_preference_updated',
      'contact_channel_preference_updated'));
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
                  'gift_message_updated',
                  'substitution_preference_updated',
                  'contact_channel_preference_updated')
      AND "from_status" IS NOT NULL
      AND "from_status" = "to_status")
  );
