-- الدفعة 134: حذف البائع النشط كل إجاباته على
-- أسئلة منتجاته المجابة بسبب موثق وتدقيق لكل
-- سؤال بلا نص محذوف وعدم تكرار عند الفراغ.
-- فهرس جزئي لنطاق العملية وحده: أسئلة بائع
-- ذات إجابة قائمة مرتبة بالمعرّف.
CREATE INDEX IF NOT EXISTS
  "product_questions_seller_answer_idx"
  ON "product_questions" ("seller_id", "id")
  WHERE "answer_text" IS NOT NULL;
ALTER TABLE "product_question_audit_log"
  DROP CONSTRAINT "product_question_audit_log_action_check",
  ADD CONSTRAINT "product_question_audit_log_action_check"
    CHECK ("action" IN (
        'question_created','question_edited','question_deleted',
        'answer_created','answer_edited','answer_deleted',
        'answers_deleted_all',
        'question_hidden','question_restored','question_reported',
        'report_actioned','report_dismissed'));
