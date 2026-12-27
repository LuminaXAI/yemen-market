-- الدفعة 35: كشف احتيال ومخاطر تشغيلية دفاعية بقواعد معلنة.
-- الدرجة إشارة مراجعة بشرية فقط: لا حظر/تجميد/إلغاء تلقائي.
-- حالة واحدة لكل كيان بقيد فريد فلا ازدواج عند إعادة التقييم
-- أو التزامن، وتدقيق إلحاقي كامل، وفصل تجريبي/حقيقي صريح.
CREATE TABLE "risk_cases" (
    "id" TEXT NOT NULL,
    "seq" SERIAL NOT NULL,
    "entity_type" TEXT NOT NULL,
    "entity_id" TEXT NOT NULL,
    "entity_ref" TEXT,
    "is_demo" BOOLEAN NOT NULL DEFAULT false,
    "score" INTEGER NOT NULL DEFAULT 0,
    "level" TEXT NOT NULL DEFAULT 'low',
    "status" TEXT NOT NULL DEFAULT 'open',
    "hits" JSONB NOT NULL DEFAULT '[]',
    "fingerprint" TEXT NOT NULL,
    "evaluation_count" INTEGER NOT NULL DEFAULT 1,
    "assigned_to_user_id" TEXT,
    "decision_reason" TEXT,
    "decided_by_user_id" TEXT,
    "decided_at" TIMESTAMPTZ(6),
    "version" INTEGER NOT NULL DEFAULT 0,
    "first_seen_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "last_evaluated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,
    CONSTRAINT "risk_cases_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "risk_cases_entity_type_check" CHECK ("entity_type" IN ('order','account','seller','driver','collection','return','coupon')),
    CONSTRAINT "risk_cases_level_check" CHECK ("level" IN ('low','medium','high','critical')),
    CONSTRAINT "risk_cases_status_check" CHECK ("status" IN ('open','under_review','confirmed_risk','dismissed','false_positive','appealed','closed')),
    CONSTRAINT "risk_cases_score_check" CHECK ("score" >= 0 AND "score" <= 100)
);
CREATE UNIQUE INDEX "risk_cases_seq_key" ON "risk_cases"("seq");
CREATE UNIQUE INDEX "risk_cases_entity_type_entity_id_key" ON "risk_cases"("entity_type", "entity_id");
CREATE INDEX "risk_cases_status_level_score_idx" ON "risk_cases"("status", "level", "score" DESC);
CREATE INDEX "risk_cases_is_demo_status_score_idx" ON "risk_cases"("is_demo", "status", "score" DESC);
CREATE INDEX "risk_cases_entity_type_status_idx" ON "risk_cases"("entity_type", "status");
CREATE INDEX "risk_cases_last_evaluated_at_idx" ON "risk_cases"("last_evaluated_at" DESC);

CREATE TABLE "risk_audit_log" (
    "id" TEXT NOT NULL,
    "seq" SERIAL NOT NULL,
    "case_id" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "actor_user_id" TEXT,
    "actor_role" TEXT,
    "from_status" TEXT,
    "to_status" TEXT NOT NULL,
    "reason" TEXT,
    "metadata" JSONB NOT NULL DEFAULT '{}',
    "at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "risk_audit_log_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "risk_audit_log_seq_key" ON "risk_audit_log"("seq");
CREATE INDEX "risk_audit_log_case_id_seq_idx" ON "risk_audit_log"("case_id", "seq");
CREATE INDEX "risk_audit_log_action_at_idx" ON "risk_audit_log"("action", "at");
ALTER TABLE "risk_audit_log" ADD CONSTRAINT "risk_audit_log_case_id_fkey"
    FOREIGN KEY ("case_id") REFERENCES "risk_cases"("id")
    ON DELETE CASCADE ON UPDATE CASCADE;
