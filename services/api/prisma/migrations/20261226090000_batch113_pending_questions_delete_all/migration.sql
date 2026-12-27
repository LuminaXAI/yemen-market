-- الدفعة 113: حذف كل أسئلة العميل المعلقة قبل
-- الإجابة دفعة واحدة، بتدقيق question_deleted
-- لكل سؤال بعلامة bulk وعدّاد فقط وبلا نص.
-- فهرس جزئي لنطاق العملية وحده: معلقة عميل
-- بترتيب التسلسل لقفل الصفوف.
CREATE INDEX IF NOT EXISTS
  "product_questions_customer_pending_seq_idx"
  ON "product_questions" ("customer_id", "seq")
  WHERE "status" = 'pending';
