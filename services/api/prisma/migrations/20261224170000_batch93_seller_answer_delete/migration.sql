-- الدفعة 93: حذف بائع المنتج لإجابته على سؤال منتج.
-- النص المحذوف لا يعود لأي عرض؛ يبقى في تدقيق أسئلة
-- المنتج وحده مع عدّاد حذف ووقت آخر حذف للبائع/الإدارة.
ALTER TABLE "product_questions"
  ADD COLUMN "answer_deleted_count" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "answer_last_deleted_at" TIMESTAMPTZ(6),
  ADD CONSTRAINT "product_questions_answer_deleted_check"
    CHECK ("answer_deleted_count" >= 0);
ALTER TABLE "product_question_audit_log"
  DROP CONSTRAINT "product_question_audit_log_action_check",
  ADD CONSTRAINT "product_question_audit_log_action_check"
    CHECK ("action" IN (
        'question_created','question_edited','question_deleted',
        'answer_created','answer_edited','answer_deleted',
        'question_hidden','question_restored','question_reported',
        'report_actioned','report_dismissed'));
