-- الدفعة 75: مطالبة تنبيه فوات نافذة توصيل مفضلة مرة واحدة
-- لكل طلب ونافذة (تاريخ|رمز)، وفعل تدقيق طلب للفوات.
ALTER TABLE "orders"
    ADD COLUMN "delivery_window_missed_key" TEXT,
    ADD COLUMN "delivery_window_missed_notified_at" TIMESTAMPTZ(6);
ALTER TABLE "orders"
    ADD CONSTRAINT "orders_delivery_window_missed_check"
    CHECK (("delivery_window_missed_key" IS NULL)
           = ("delivery_window_missed_notified_at" IS NULL));
CREATE INDEX "orders_delivery_window_missed_idx"
    ON "orders"("status", "delivery_window_date");
ALTER TABLE "order_audit_log"
    DROP CONSTRAINT "order_audit_log_action_valid",
    ADD CONSTRAINT "order_audit_log_action_valid"
    CHECK ("action" IN ('created', 'status_changed', 'cancelled',
        'delivery_window_changed', 'delivery_window_missed'));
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
                    'delivery_window_missed')
        AND "from_status" IS NOT NULL
        AND "from_status" = "to_status")
    );
