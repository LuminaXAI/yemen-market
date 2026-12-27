-- الدفعة 26: جاهزية تشغيل ونسخ ومراقبة محلية.
-- نسخ مشفر محلي فقط (لا رفع خارجي مدّعى)، تنبيهات داخلية فقط
-- (لا SMS/FCM/مراقبة خارجية)، وتدقيق عمليات يدخل السجل الموحد.
-- لا أسرار أو مفاتيح أو رموز في أي جدول هنا؛ بصمة مفتاح مقصوصة
-- للتمييز فقط ووسم صريح إن كان مفتاح البيئة تجريبياً.

CREATE TABLE "ops_backup_runs" (
  "id" TEXT NOT NULL,
  "seq" SERIAL NOT NULL,
  "kind" TEXT NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'running',
  "backup_id" TEXT,
  "actor_user_id" TEXT,
  "actor_role" TEXT,
  "reason" TEXT,
  "database_name" TEXT,
  "sha256" TEXT,
  "size_bytes" BIGINT,
  "storage_file_count" INTEGER,
  "storage_bytes" BIGINT,
  "key_id" TEXT,
  "is_demo_key" BOOLEAN NOT NULL DEFAULT false,
  "verified" BOOLEAN NOT NULL DEFAULT false,
  "retention_deleted" INTEGER NOT NULL DEFAULT 0,
  "error_code" TEXT,
  "error_message" TEXT,
  "started_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "finished_at" TIMESTAMPTZ(6),
  CONSTRAINT "ops_backup_runs_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "ops_backup_runs_kind_check"
    CHECK ("kind" IN ('manual', 'scheduled', 'pre_migration')),
  CONSTRAINT "ops_backup_runs_status_check"
    CHECK ("status" IN ('running', 'succeeded', 'failed')),
  CONSTRAINT "ops_backup_runs_succeeded_check"
    CHECK ("status" <> 'succeeded' OR ("backup_id" IS NOT NULL AND "sha256" IS NOT NULL AND "verified")),
  CONSTRAINT "ops_backup_runs_failed_check"
    CHECK ("status" <> 'failed' OR "error_code" IS NOT NULL)
);
CREATE UNIQUE INDEX "ops_backup_runs_seq_key" ON "ops_backup_runs"("seq");
CREATE UNIQUE INDEX "ops_backup_runs_backup_id_key" ON "ops_backup_runs"("backup_id");
CREATE INDEX "ops_backup_runs_status_started_idx"
  ON "ops_backup_runs"("status", "started_at" DESC);
CREATE INDEX "ops_backup_runs_kind_started_idx"
  ON "ops_backup_runs"("kind", "started_at" DESC);

CREATE TABLE "ops_restore_drills" (
  "id" TEXT NOT NULL,
  "seq" SERIAL NOT NULL,
  "backup_id" TEXT NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'running',
  "actor_user_id" TEXT,
  "actor_role" TEXT,
  "reason" TEXT,
  "target_database" TEXT,
  "checks" JSONB NOT NULL DEFAULT '{}',
  "error_code" TEXT,
  "error_message" TEXT,
  "started_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "finished_at" TIMESTAMPTZ(6),
  CONSTRAINT "ops_restore_drills_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "ops_restore_drills_status_check"
    CHECK ("status" IN ('running', 'succeeded', 'failed')),
  CONSTRAINT "ops_restore_drills_target_check"
    CHECK ("target_database" IS NULL OR "target_database" LIKE 'yemen_market_restore_drill_%')
);
CREATE UNIQUE INDEX "ops_restore_drills_seq_key" ON "ops_restore_drills"("seq");
CREATE INDEX "ops_restore_drills_backup_started_idx"
  ON "ops_restore_drills"("backup_id", "started_at" DESC);
CREATE INDEX "ops_restore_drills_status_started_idx"
  ON "ops_restore_drills"("status", "started_at" DESC);

CREATE TABLE "ops_alerts" (
  "id" TEXT NOT NULL,
  "seq" SERIAL NOT NULL,
  "alert_key" TEXT NOT NULL,
  "kind" TEXT NOT NULL,
  "severity" TEXT NOT NULL DEFAULT 'warning',
  "status" TEXT NOT NULL DEFAULT 'active',
  "title_ar" TEXT NOT NULL,
  "detail_ar" TEXT NOT NULL,
  "occurrences" INTEGER NOT NULL DEFAULT 1,
  "first_seen_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "last_seen_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "resolved_at" TIMESTAMPTZ(6),
  "acknowledged_by_user_id" TEXT,
  "acknowledged_at" TIMESTAMPTZ(6),
  CONSTRAINT "ops_alerts_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "ops_alerts_severity_check"
    CHECK ("severity" IN ('warning', 'critical')),
  CONSTRAINT "ops_alerts_status_check"
    CHECK ("status" IN ('active', 'resolved')),
  CONSTRAINT "ops_alerts_occurrences_check" CHECK ("occurrences" >= 1)
);
CREATE UNIQUE INDEX "ops_alerts_seq_key" ON "ops_alerts"("seq");
-- تنبيه نشط واحد لكل مفتاح: التكرار يزيد العدّاد لا صفوفاً مكررة.
CREATE UNIQUE INDEX "ops_alerts_active_key_idx"
  ON "ops_alerts"("alert_key") WHERE "status" = 'active';
CREATE INDEX "ops_alerts_status_last_seen_idx"
  ON "ops_alerts"("status", "last_seen_at" DESC);

CREATE TABLE "ops_job_heartbeats" (
  "job_key" TEXT NOT NULL,
  "last_started_at" TIMESTAMPTZ(6),
  "last_succeeded_at" TIMESTAMPTZ(6),
  "last_failed_at" TIMESTAMPTZ(6),
  "last_error_code" TEXT,
  "next_due_at" TIMESTAMPTZ(6),
  "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "ops_job_heartbeats_pkey" PRIMARY KEY ("job_key")
);

CREATE TABLE "ops_audit_log" (
  "id" TEXT NOT NULL,
  "seq" SERIAL NOT NULL,
  "action" TEXT NOT NULL,
  "actor_user_id" TEXT,
  "actor_role" TEXT,
  "entity_type" TEXT NOT NULL,
  "entity_id" TEXT NOT NULL,
  "reason" TEXT,
  "metadata" JSONB NOT NULL DEFAULT '{}',
  "at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "ops_audit_log_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "ops_audit_log_seq_key" ON "ops_audit_log"("seq");
CREATE INDEX "ops_audit_log_entity_at_idx"
  ON "ops_audit_log"("entity_type", "entity_id", "at" DESC);
CREATE INDEX "ops_audit_log_action_at_idx"
  ON "ops_audit_log"("action", "at" DESC);
