-- الدفعة 36: مهام تشغيل داخلية ومتابعة موظفين.
-- مهمة مرتبطة اختيارياً بكيان واحد يتحقق الخادم من وجوده، بمرجع
-- مقروء آمن ولقطة isDemo من الكيان (أو تصريح منشئ للمهمة العامة).
-- الإسناد فقط لموظف إدارة نشط موجود فعلاً. تعليقات إلحاقية بلا
-- حذف صامت، وتدقيق كامل يدخل السجل الموحد بمصدر tasks. لا هاتف
-- أو عنوان عميل أو رموز في المهمة أو تعليقاتها أو تنبيهها.
CREATE TABLE "ops_tasks" (
    "id" TEXT NOT NULL,
    "seq" SERIAL NOT NULL,
    "title" TEXT NOT NULL,
    "description" TEXT,
    "category" TEXT NOT NULL DEFAULT 'general',
    "priority" TEXT NOT NULL DEFAULT 'normal',
    "status" TEXT NOT NULL DEFAULT 'open',
    "entity_type" TEXT,
    "entity_id" TEXT,
    "entity_ref" TEXT,
    "is_demo" BOOLEAN NOT NULL DEFAULT false,
    "created_by_user_id" TEXT NOT NULL,
    "assigned_to_user_id" TEXT,
    "due_at" TIMESTAMPTZ(6),
    "escalation_level" INTEGER NOT NULL DEFAULT 0,
    "escalated_at" TIMESTAMPTZ(6),
    "escalation_reason" TEXT,
    "escalated_to_user_id" TEXT,
    "completed_at" TIMESTAMPTZ(6),
    "cancelled_at" TIMESTAMPTZ(6),
    "cancel_reason" TEXT,
    "reopened_count" INTEGER NOT NULL DEFAULT 0,
    "version" INTEGER NOT NULL DEFAULT 0,
    "create_idempotency_key" TEXT,
    "create_fingerprint" TEXT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL,
    CONSTRAINT "ops_tasks_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "ops_tasks_category_check" CHECK ("category" IN ('operations','support','review','finance','delivery','general')),
    CONSTRAINT "ops_tasks_priority_check" CHECK ("priority" IN ('low','normal','high','critical')),
    CONSTRAINT "ops_tasks_status_check" CHECK ("status" IN ('open','in_progress','waiting','done','cancelled')),
    CONSTRAINT "ops_tasks_entity_type_check" CHECK ("entity_type" IS NULL OR "entity_type" IN ('order','seller','driver','support_conversation','risk_case','seller_settlement')),
    CONSTRAINT "ops_tasks_entity_pair_check" CHECK (("entity_type" IS NULL) = ("entity_id" IS NULL)),
    CONSTRAINT "ops_tasks_escalation_level_check" CHECK ("escalation_level" >= 0 AND "escalation_level" <= 3),
    CONSTRAINT "ops_tasks_version_check" CHECK ("version" >= 0),
    CONSTRAINT "ops_tasks_reopened_count_check" CHECK ("reopened_count" >= 0),
    CONSTRAINT "ops_tasks_title_length_check" CHECK (char_length("title") >= 3 AND char_length("title") <= 160),
    CONSTRAINT "ops_tasks_completed_check" CHECK (("status" = 'done') = ("completed_at" IS NOT NULL)),
    CONSTRAINT "ops_tasks_cancelled_check" CHECK (("status" = 'cancelled') = ("cancelled_at" IS NOT NULL))
);
CREATE UNIQUE INDEX "ops_tasks_seq_key" ON "ops_tasks"("seq");
CREATE UNIQUE INDEX "ops_tasks_create_idempotency_key_key" ON "ops_tasks"("create_idempotency_key");
CREATE INDEX "ops_tasks_assigned_to_user_id_status_due_at_idx" ON "ops_tasks"("assigned_to_user_id", "status", "due_at");
CREATE INDEX "ops_tasks_status_due_at_idx" ON "ops_tasks"("status", "due_at");
CREATE INDEX "ops_tasks_entity_type_entity_id_idx" ON "ops_tasks"("entity_type", "entity_id");
CREATE INDEX "ops_tasks_is_demo_status_idx" ON "ops_tasks"("is_demo", "status");
CREATE INDEX "ops_tasks_created_by_user_id_status_idx" ON "ops_tasks"("created_by_user_id", "status");
CREATE INDEX "ops_tasks_category_status_idx" ON "ops_tasks"("category", "status");
CREATE INDEX "ops_tasks_priority_status_idx" ON "ops_tasks"("priority", "status");
ALTER TABLE "ops_tasks" ADD CONSTRAINT "ops_tasks_created_by_user_id_fkey"
    FOREIGN KEY ("created_by_user_id") REFERENCES "users"("id")
    ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "ops_tasks" ADD CONSTRAINT "ops_tasks_assigned_to_user_id_fkey"
    FOREIGN KEY ("assigned_to_user_id") REFERENCES "users"("id")
    ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "ops_tasks" ADD CONSTRAINT "ops_tasks_escalated_to_user_id_fkey"
    FOREIGN KEY ("escalated_to_user_id") REFERENCES "users"("id")
    ON DELETE SET NULL ON UPDATE CASCADE;

CREATE TABLE "ops_task_comments" (
    "id" TEXT NOT NULL,
    "seq" SERIAL NOT NULL,
    "task_id" TEXT NOT NULL,
    "author_user_id" TEXT NOT NULL,
    "author_role" TEXT NOT NULL,
    "body" TEXT NOT NULL,
    "hidden_at" TIMESTAMPTZ(6),
    "hidden_by_user_id" TEXT,
    "hidden_reason" TEXT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "ops_task_comments_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "ops_task_comments_body_length_check" CHECK (char_length("body") >= 1 AND char_length("body") <= 2000),
    CONSTRAINT "ops_task_comments_hidden_check" CHECK (("hidden_at" IS NULL) = ("hidden_reason" IS NULL))
);
CREATE UNIQUE INDEX "ops_task_comments_seq_key" ON "ops_task_comments"("seq");
CREATE INDEX "ops_task_comments_task_id_seq_idx" ON "ops_task_comments"("task_id", "seq");
CREATE INDEX "ops_task_comments_author_user_id_created_at_idx" ON "ops_task_comments"("author_user_id", "created_at");
ALTER TABLE "ops_task_comments" ADD CONSTRAINT "ops_task_comments_task_id_fkey"
    FOREIGN KEY ("task_id") REFERENCES "ops_tasks"("id")
    ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ops_task_comments" ADD CONSTRAINT "ops_task_comments_author_user_id_fkey"
    FOREIGN KEY ("author_user_id") REFERENCES "users"("id")
    ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "ops_task_comments" ADD CONSTRAINT "ops_task_comments_hidden_by_user_id_fkey"
    FOREIGN KEY ("hidden_by_user_id") REFERENCES "users"("id")
    ON DELETE SET NULL ON UPDATE CASCADE;

CREATE TABLE "ops_task_audit_log" (
    "id" TEXT NOT NULL,
    "seq" SERIAL NOT NULL,
    "task_id" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "actor_user_id" TEXT,
    "actor_role" TEXT,
    "from_status" TEXT,
    "to_status" TEXT,
    "reason" TEXT,
    "metadata" JSONB NOT NULL DEFAULT '{}',
    "at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "ops_task_audit_log_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "ops_task_audit_log_seq_key" ON "ops_task_audit_log"("seq");
CREATE INDEX "ops_task_audit_log_task_id_seq_idx" ON "ops_task_audit_log"("task_id", "seq");
CREATE INDEX "ops_task_audit_log_action_at_idx" ON "ops_task_audit_log"("action", "at");
ALTER TABLE "ops_task_audit_log" ADD CONSTRAINT "ops_task_audit_log_task_id_fkey"
    FOREIGN KEY ("task_id") REFERENCES "ops_tasks"("id")
    ON DELETE CASCADE ON UPDATE CASCADE;
