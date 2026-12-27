-- الدفعة 139: حذف العميل كل مراجعاته
-- حذفاً ناعماً. فهرس نطاق العملية مرتباً.
CREATE INDEX IF NOT EXISTS
  "product_reviews_customer_status_seq_idx"
  ON "product_reviews" ("customer_id", "status", "seq");
