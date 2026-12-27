-- الدفعة 136: حذف العميل لمراجعته حذفاً
-- ناعماً (status=deleted) مع وقت الحذف،
-- وفهرس نطاق مراجعات عميل بحالتها.
ALTER TABLE "product_reviews"
  ADD COLUMN IF NOT EXISTS "deleted_at" TIMESTAMPTZ(6);
CREATE INDEX IF NOT EXISTS
  "product_reviews_customer_status_idx"
  ON "product_reviews" ("customer_id", "status");
ALTER TABLE "product_reviews"
  DROP CONSTRAINT "product_reviews_status_valid";
ALTER TABLE "product_reviews"
  ADD CONSTRAINT "product_reviews_status_valid"
  CHECK ("status" IN ('published', 'hidden', 'deleted'));
ALTER TABLE "product_reviews"
  DROP CONSTRAINT "product_reviews_state_shape";
ALTER TABLE "product_reviews"
  ADD CONSTRAINT "product_reviews_state_shape" CHECK (
    ("status" = 'published' AND "hidden_at" IS NULL
      AND "hidden_reason" IS NULL AND "deleted_at" IS NULL)
    OR ("status" = 'hidden' AND "hidden_by_user_id" IS NOT NULL
      AND "hidden_at" IS NOT NULL
      AND length(btrim("hidden_reason")) >= 3
      AND "deleted_at" IS NULL)
    OR ("status" = 'deleted' AND "deleted_at" IS NOT NULL
      AND "comment" IS NULL));
