-- الدفعة 73: تدقيق منع تعيين سائق غير متاح بسياقه؛ إشعارات
-- تغير الإتاحة ومنع التعيين Outbox داخلي بلا جدول جديد.
ALTER TABLE "driver_availability_audit_log"
    ADD COLUMN "context_type" TEXT,
    ADD COLUMN "context_id" TEXT;
ALTER TABLE "driver_availability_audit_log"
    DROP CONSTRAINT "driver_availability_audit_log_action_check";
ALTER TABLE "driver_availability_audit_log"
    ADD CONSTRAINT "driver_availability_audit_log_action_check"
    CHECK ("action" IN (
        'driver_availability_set', 'driver_assignment_blocked'));
ALTER TABLE "driver_availability_audit_log"
    ADD CONSTRAINT "driver_availability_audit_log_context_check"
    CHECK (
        ("context_type" IS NULL AND "context_id" IS NULL)
        OR ("context_type" IN (
                'shipment_assignment', 'return_pickup_assignment')
            AND "context_id" IS NOT NULL
            AND length("context_id") BETWEEN 1 AND 128));
CREATE INDEX "driver_availability_audit_log_context_idx"
    ON "driver_availability_audit_log"("context_type", "context_id");
