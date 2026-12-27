-- الدفعة 145: نسخ الإدارة عنصر محتوى غير سياسة
-- بمعرّف جديد مسودة. قيد أفعال تدقيق المحتوى
-- يشمل فعل النسخ الجديد وكل الأفعال القائمة.
ALTER TABLE "content_audit_logs"
    ADD CONSTRAINT "content_audit_logs_action_check"
    CHECK ("action" IN (
        'content_created', 'content_updated',
        'content_duplicated', 'version_created',
        'version_updated', 'version_published',
        'version_scheduled', 'version_archived',
        'version_rollback'
    ));
