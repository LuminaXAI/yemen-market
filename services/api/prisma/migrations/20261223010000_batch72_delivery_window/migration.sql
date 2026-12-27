-- الدفعة 72: نافذة توصيل مفضلة بلقطة طلب (تفضيل لا وعد).
ALTER TABLE "orders"
    ADD COLUMN "delivery_window_date" TEXT,
    ADD COLUMN "delivery_window_code" TEXT,
    ADD COLUMN "delivery_window_updated_at" TIMESTAMPTZ(6);
ALTER TABLE "orders"
    ADD CONSTRAINT "orders_delivery_window_code_check"
    CHECK ("delivery_window_code" IS NULL OR "delivery_window_code" IN
        ('morning', 'afternoon', 'evening', 'any')),
    ADD CONSTRAINT "orders_delivery_window_pair_check"
    CHECK (("delivery_window_date" IS NULL)
           = ("delivery_window_code" IS NULL));
CREATE INDEX "orders_delivery_window_idx"
    ON "orders"("delivery_window_date", "delivery_window_code");
-- فعل تدقيق جديد لتعديل النافذة داخل تدقيق الطلب القائم.
ALTER TABLE "order_audit_log"
    DROP CONSTRAINT "order_audit_log_action_valid",
    ADD CONSTRAINT "order_audit_log_action_valid"
    CHECK ("action" IN ('created', 'status_changed', 'cancelled',
        'delivery_window_changed'));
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
      ("action" = 'delivery_window_changed'
        AND "from_status" IS NOT NULL
        AND "from_status" = "to_status")
    );
