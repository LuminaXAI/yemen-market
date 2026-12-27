-- الدفعة 133: حذف البائع النشط كل ردوده على
-- مراجعات منتجاته المنشورة بسبب موثق وتدقيق
-- لكل مراجعة بلا نص محذوف وعدم تكرار عند
-- الفراغ. فهرس جزئي لنطاق العملية وحده:
-- مراجعات بائع ذات رد قائم مرتبة بالمعرّف.
CREATE INDEX IF NOT EXISTS
  "product_reviews_seller_reply_idx"
  ON "product_reviews" ("seller_id", "id")
  WHERE "seller_reply_text" IS NOT NULL;
