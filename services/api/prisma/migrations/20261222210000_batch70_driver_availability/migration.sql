-- الدفعة 70: إتاحة سائق معلنة ذاتياً؛ Seed بلا إتاحة.
CREATE TABLE "driver_availability" (
    "driver_user_id" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'available',
    "unavailable_until" TIMESTAMPTZ(6),
    "preferred_governorate_code" TEXT,
    "version" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,
    CONSTRAINT "driver_availability_pkey" PRIMARY KEY ("driver_user_id"),
    CONSTRAINT "driver_availability_status_check"
        CHECK ("status" IN ('available', 'unavailable')),
    CONSTRAINT "driver_availability_version_check" CHECK ("version" >= 0),
    CONSTRAINT "driver_availability_until_check"
        CHECK ("status" = 'unavailable' OR "unavailable_until" IS NULL)
);
CREATE INDEX "driver_availability_status_until_idx"
    ON "driver_availability"("status", "unavailable_until");
ALTER TABLE "driver_availability"
    ADD CONSTRAINT "driver_availability_driver_user_id_fkey"
    FOREIGN KEY ("driver_user_id") REFERENCES "users"("id")
    ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "driver_availability_audit_log" (
    "id" TEXT NOT NULL,
    "seq" SERIAL NOT NULL,
    "driver_user_id" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "driver_availability_audit_log_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "driver_availability_audit_log_action_check"
        CHECK ("action" IN ('driver_availability_set')),
    CONSTRAINT "driver_availability_audit_log_status_check"
        CHECK ("status" IN ('available', 'unavailable'))
);
CREATE UNIQUE INDEX "driver_availability_audit_log_seq_key"
    ON "driver_availability_audit_log"("seq");
CREATE INDEX "driver_availability_audit_log_driver_seq_idx"
    ON "driver_availability_audit_log"("driver_user_id", "seq" DESC);
ALTER TABLE "driver_availability_audit_log"
    ADD CONSTRAINT "driver_availability_audit_log_driver_user_id_fkey"
    FOREIGN KEY ("driver_user_id") REFERENCES "users"("id")
    ON DELETE RESTRICT ON UPDATE CASCADE;
