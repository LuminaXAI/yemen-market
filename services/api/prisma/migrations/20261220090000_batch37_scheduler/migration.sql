-- الدفعة 37: جدولة أعمال داخلية آمنة.
-- كتالوج أعمال ثابت في الكود فقط: لا أعمال حرة من المستخدم، ولا
-- أعمال مالية تلقائية (لا انتهاء دفع تحويل ولا حذف حساب ولا
-- تسويات/استرداد). صفوف الأعمال تُبذر من الكتالوج عند أول
-- استخدام محافظة على إعداد قائم، ولا Seed لأعمال أو تشغيلات.
-- فهرس جزئي فريد يمنع تشغيلين نشطين (queued/running) للعمل نفسه،
-- ومفتاح منع تكرار حتمي للمجدول يمنع إدراج الاستحقاق نفسه مرتين.
CREATE TABLE "scheduled_jobs" (
    "key" TEXT NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "interval_minutes" INTEGER NOT NULL,
    "scope" TEXT NOT NULL DEFAULT 'all',
    "next_run_at" TIMESTAMPTZ(6),
    "last_run_at" TIMESTAMPTZ(6),
    "last_status" TEXT,
    "version" INTEGER NOT NULL DEFAULT 0,
    "updated_by_user_id" TEXT,
    "updated_by_role" TEXT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,
    CONSTRAINT "scheduled_jobs_pkey" PRIMARY KEY ("key"),
    CONSTRAINT "scheduled_jobs_interval_check" CHECK ("interval_minutes" >= 5 AND "interval_minutes" <= 43200),
    CONSTRAINT "scheduled_jobs_scope_check" CHECK ("scope" IN ('all','demo','real')),
    CONSTRAINT "scheduled_jobs_last_status_check" CHECK ("last_status" IS NULL OR "last_status" IN ('queued','running','succeeded','failed','dead','skipped')),
    CONSTRAINT "scheduled_jobs_version_check" CHECK ("version" >= 0),
    CONSTRAINT "scheduled_jobs_key_check" CHECK ("key" ~ '^[a-z][a-z0-9_]{2,63}$')
);
CREATE INDEX "scheduled_jobs_enabled_next_run_at_idx" ON "scheduled_jobs"("enabled", "next_run_at");

CREATE TABLE "scheduled_job_runs" (
    "id" TEXT NOT NULL,
    "seq" SERIAL NOT NULL,
    "job_key" TEXT NOT NULL,
    "trigger" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'queued',
    "attempt" INTEGER NOT NULL DEFAULT 1,
    "max_attempts" INTEGER NOT NULL,
    "scope" TEXT NOT NULL DEFAULT 'all',
    "scheduled_for" TIMESTAMPTZ(6),
    "available_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "started_at" TIMESTAMPTZ(6),
    "finished_at" TIMESTAMPTZ(6),
    "duration_ms" INTEGER,
    "worker_id" TEXT,
    "lease_expires_at" TIMESTAMPTZ(6),
    "dedupe_key" TEXT NOT NULL,
    "result" JSONB,
    "error_code" TEXT,
    "error_message" TEXT,
    "actor_user_id" TEXT,
    "actor_role" TEXT,
    "reason" TEXT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,
    CONSTRAINT "scheduled_job_runs_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "scheduled_job_runs_trigger_check" CHECK ("trigger" IN ('scheduled','manual','retry')),
    CONSTRAINT "scheduled_job_runs_status_check" CHECK ("status" IN ('queued','running','succeeded','failed','dead','skipped')),
    CONSTRAINT "scheduled_job_runs_scope_check" CHECK ("scope" IN ('all','demo','real')),
    CONSTRAINT "scheduled_job_runs_attempt_check" CHECK ("attempt" >= 1 AND "max_attempts" >= 1 AND "attempt" <= "max_attempts" + 10),
    CONSTRAINT "scheduled_job_runs_duration_check" CHECK ("duration_ms" IS NULL OR "duration_ms" >= 0),
    CONSTRAINT "scheduled_job_runs_running_lease_check" CHECK ("status" <> 'running' OR "lease_expires_at" IS NOT NULL),
    CONSTRAINT "scheduled_job_runs_finished_check" CHECK (("status" IN ('succeeded','failed','dead','skipped')) = ("finished_at" IS NOT NULL))
);
CREATE UNIQUE INDEX "scheduled_job_runs_seq_key" ON "scheduled_job_runs"("seq");
CREATE UNIQUE INDEX "scheduled_job_runs_dedupe_key_key" ON "scheduled_job_runs"("dedupe_key");
CREATE INDEX "scheduled_job_runs_status_available_at_seq_idx" ON "scheduled_job_runs"("status", "available_at", "seq");
CREATE INDEX "scheduled_job_runs_job_key_created_at_idx" ON "scheduled_job_runs"("job_key", "created_at" DESC);
CREATE INDEX "scheduled_job_runs_status_lease_expires_at_idx" ON "scheduled_job_runs"("status", "lease_expires_at");
-- تشغيل نشط واحد فقط لكل عمل مهما تزامنت العمليات والمشرفون.
CREATE UNIQUE INDEX "scheduled_job_runs_one_active_per_job_idx"
    ON "scheduled_job_runs"("job_key")
    WHERE "status" IN ('queued','running');
ALTER TABLE "scheduled_job_runs" ADD CONSTRAINT "scheduled_job_runs_job_key_fkey"
    FOREIGN KEY ("job_key") REFERENCES "scheduled_jobs"("key")
    ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE TABLE "scheduled_job_audit_log" (
    "id" TEXT NOT NULL,
    "seq" SERIAL NOT NULL,
    "job_key" TEXT,
    "run_id" TEXT,
    "action" TEXT NOT NULL,
    "actor_user_id" TEXT,
    "actor_role" TEXT,
    "reason" TEXT,
    "metadata" JSONB NOT NULL DEFAULT '{}',
    "at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "scheduled_job_audit_log_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "scheduled_job_audit_log_seq_key" ON "scheduled_job_audit_log"("seq");
CREATE INDEX "scheduled_job_audit_log_job_key_seq_idx" ON "scheduled_job_audit_log"("job_key", "seq" DESC);
CREATE INDEX "scheduled_job_audit_log_action_at_idx" ON "scheduled_job_audit_log"("action", "at");
