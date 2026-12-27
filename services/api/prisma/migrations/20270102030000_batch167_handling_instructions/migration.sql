-- الدفعة 167: تعليمات مناولة البائع لطرود فرعيه
-- (قابل للكسر/عمودي/تبريد/ثقيل/لا تكديس) قبل
-- تسليم الطرود. إرشاد تشغيل لا رسم ولا حالة.
ALTER TABLE "seller_suborders"
  ADD COLUMN "handling_codes" TEXT,
  ADD COLUMN "handling_note" TEXT,
  ADD COLUMN "handling_updated_at" TIMESTAMPTZ(6),
  ADD COLUMN "handling_updated_by_user_id" TEXT;
ALTER TABLE "seller_suborders"
  ADD CONSTRAINT "seller_suborders_handling_shape"
    CHECK (
      ("handling_codes" IS NULL
        AND "handling_note" IS NULL
        AND "handling_updated_at" IS NULL
        AND "handling_updated_by_user_id" IS NULL)
      OR ("handling_codes" IS NOT NULL
        AND "handling_codes" ~ '^(fragile|keep_upright|cold_chain|heavy|no_stack)(,(fragile|keep_upright|cold_chain|heavy|no_stack))*$'
        AND "handling_updated_at" IS NOT NULL
        AND "handling_updated_by_user_id" IS NOT NULL
        AND length(btrim("handling_updated_by_user_id")) > 0
        AND ("handling_note" IS NULL
          OR (char_length(btrim("handling_note")) > 0
            AND char_length("handling_note") <= 300)))
    );
CREATE INDEX IF NOT EXISTS
  "seller_suborders_seller_handling_idx"
  ON "seller_suborders" ("seller_id", "handling_updated_at");
