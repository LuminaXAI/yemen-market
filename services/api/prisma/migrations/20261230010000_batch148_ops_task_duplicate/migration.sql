-- الدفعة 148: نسخ مهمة تشغيل مرئية لمفتوحة
-- جديدة بمهلة مستقبلية ومفتاح عدم تكرار.
-- قيد أفعال تدقيق المهام وفهرس مصدر النسخ.
ALTER TABLE "ops_task_audit_log"
    ADD CONSTRAINT "ops_task_audit_log_action_check"
    CHECK ("action" IN (
        'task_created', 'task_updated', 'task_assigned',
        'task_reassigned', 'task_unassigned',
        'task_status_changed', 'task_cancelled',
        'task_reopened', 'task_escalated', 'task_commented',
        'task_comment_hidden', 'task_deadline_alerted',
        'task_duplicated', 'report_export'
    ));
CREATE INDEX IF NOT EXISTS
  "ops_tasks_created_by_title_idx"
  ON "ops_tasks" ("created_by_user_id", "title");
