-- الدفعة 169: إشعار تأخير تجهيز البائع قبل
-- التعبئة بمدة وسبب معلنين؛ تقدير لا وعد ولا رسم.
ALTER TABLE "seller_suborders"
  ADD COLUMN "preparation_delay_minutes" INTEGER,
  ADD COLUMN "preparation_delay_reason" TEXT,
  ADD COLUMN "preparation_delay_note" TEXT,
  ADD COLUMN "preparation_delay_count" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "preparation_delay_updated_at" TIMESTAMPTZ(6),
  ADD COLUMN "preparation_delay_by_user_id" TEXT;
ALTER TABLE "seller_suborders"
  ADD CONSTRAINT "seller_suborders_preparation_delay_shape"
    CHECK (
      ("preparation_delay_minutes" IS NULL
        AND "preparation_delay_reason" IS NULL
        AND "preparation_delay_note" IS NULL
        AND "preparation_delay_count" = 0
        AND "preparation_delay_updated_at" IS NULL
        AND "preparation_delay_by_user_id" IS NULL)
      OR ("preparation_delay_minutes" IN (30, 60, 120, 240)
        AND "preparation_delay_reason" IN
          ('stock_check', 'supplier_wait', 'staff_busy',
           'power_outage', 'other')
        AND "preparation_delay_count" > 0
        AND "preparation_delay_updated_at" IS NOT NULL
        AND "preparation_delay_by_user_id" IS NOT NULL
        AND length(btrim("preparation_delay_by_user_id")) > 0
        AND ("preparation_delay_note" IS NULL
          OR (char_length(btrim("preparation_delay_note")) > 0
            AND char_length("preparation_delay_note") <= 300)))
    );
CREATE INDEX IF NOT EXISTS
  "seller_suborders_seller_prep_delay_idx"
  ON "seller_suborders" ("seller_id", "preparation_delay_updated_at");
