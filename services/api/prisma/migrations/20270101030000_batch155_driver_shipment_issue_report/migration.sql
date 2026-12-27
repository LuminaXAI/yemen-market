-- الدفعة 155: بلاغ عائق توصيل من السائق ينشئ
-- مهمة تشغيل مرتبطة بالطلب. فعل تدقيق شحنة
-- جديد وفهرس مهام توصيل مفتوحة مرتبطة.
ALTER TABLE "shipment_audit_log"
  DROP CONSTRAINT "shipment_audit_log_action_valid",
  DROP CONSTRAINT "shipment_audit_log_shape";
ALTER TABLE "shipment_audit_log"
  ADD CONSTRAINT "shipment_audit_log_action_valid"
    CHECK ("action" IN ('assigned', 'assignment_accepted',
      'assignment_rejected', 'status_changed', 'cod_full',
      'cod_partial', 'cod_refused', 'delivery_otp_failed',
      'delivery_otp_regenerated', 'delivered', 'cod_settled',
      'order_cancelled', 'issue_reported')),
  ADD CONSTRAINT "shipment_audit_log_shape"
    CHECK (
      ("action" = 'assigned' AND "from_status" IS NULL
        AND "to_status" = 'assigned')
      OR ("action" IN ('assignment_accepted',
          'assignment_rejected')
        AND "from_status" = 'assigned'
        AND "to_status" = 'assigned')
      OR ("action" = 'status_changed'
        AND "from_status" IS NOT NULL
        AND "from_status" <> "to_status"
        AND "to_status" <> 'cancelled')
      OR ("action" IN ('cod_full', 'cod_partial', 'cod_refused')
        AND "from_status" = "to_status"
        AND "to_status" IN ('picked_up', 'on_the_way', 'arrived',
          'delivered'))
      OR ("action" IN ('delivery_otp_failed',
          'delivery_otp_regenerated', 'cod_settled')
        AND "from_status" IS NOT NULL
        AND "from_status" = "to_status")
      OR ("action" = 'issue_reported'
        AND "from_status" IS NOT NULL
        AND "from_status" = "to_status"
        AND "to_status" IN ('assigned', 'picked_up',
          'on_the_way', 'arrived', 'delivery_failed'))
      OR ("action" = 'delivered' AND "from_status" = 'arrived'
        AND "to_status" = 'delivered')
      OR ("action" = 'order_cancelled'
        AND "from_status" = 'assigned'
        AND "to_status" = 'cancelled')
    );
CREATE INDEX IF NOT EXISTS
  "ops_tasks_delivery_open_entity_idx"
  ON "ops_tasks" ("category", "status", "entity_type", "entity_id");
