-- الدفعة 76: مطالبة إشعار انتهاء عدم إتاحة سائق مرة واحدة
-- لكل إصدار/نهاية، وفعل تدقيق انتهاء بفاعل نظام.
ALTER TABLE "driver_availability"
    ADD COLUMN "expiry_notified_key" TEXT,
    ADD COLUMN "expiry_notified_at" TIMESTAMPTZ(6);
ALTER TABLE "driver_availability"
    ADD CONSTRAINT "driver_availability_expiry_claim_check"
    CHECK (("expiry_notified_key" IS NULL)
           = ("expiry_notified_at" IS NULL));
ALTER TABLE "driver_availability_audit_log"
    ADD COLUMN "actor_user_id" TEXT,
    ADD COLUMN "actor_role" TEXT;
ALTER TABLE "driver_availability_audit_log"
    DROP CONSTRAINT "driver_availability_audit_log_action_check",
    ADD CONSTRAINT "driver_availability_audit_log_action_check"
    CHECK ("action" IN (
        'driver_availability_set', 'driver_assignment_blocked',
        'driver_availability_expired'));
ALTER TABLE "driver_availability_audit_log"
    DROP CONSTRAINT "driver_availability_audit_log_context_check",
    ADD CONSTRAINT "driver_availability_audit_log_context_check"
    CHECK (
        ("context_type" IS NULL AND "context_id" IS NULL)
        OR ("context_type" IN (
                'shipment_assignment', 'return_pickup_assignment',
                'availability_expiry')
            AND "context_id" IS NOT NULL
            AND length("context_id") BETWEEN 1 AND 128));
