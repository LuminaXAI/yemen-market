-- الدفعة 135: إلغاء العميل كل تصويتات «مفيد»
-- الخاصة به دفعة واحدة بتدقيق لكل مراجعة
-- بعدّادها وعدم تكرار عند الفراغ. فهرس
-- لنطاق العملية وحده: تصويتات عميل مرتبة.
CREATE INDEX IF NOT EXISTS
  "review_helpful_votes_customer_seq_idx"
  ON "review_helpful_votes" ("customer_id", "seq");
