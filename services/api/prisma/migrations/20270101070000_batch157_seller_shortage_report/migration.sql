-- الدفعة 157: بلاغ نقص عنصر من البائع قبل التعبئة.
-- آخر بلاغ نقص على الفرعي بعدّادات فقط وقيد شكل
-- وفهرس بائع/وقت. المهمة والتدقيق والإشعار في
-- جداولها القائمة؛ لا تغيير طلب أو مخزون أو مال.
ALTER TABLE "seller_suborders"
  ADD COLUMN "shortage_reported_at" TIMESTAMPTZ(6),
  ADD COLUMN "shortage_item_count" INTEGER,
  ADD COLUMN "shortage_unit_count" INTEGER;
ALTER TABLE "seller_suborders"
  ADD CONSTRAINT "seller_suborders_shortage_shape"
    CHECK (
      ("shortage_reported_at" IS NULL
        AND "shortage_item_count" IS NULL
        AND "shortage_unit_count" IS NULL)
      OR ("shortage_reported_at" IS NOT NULL
        AND "shortage_item_count" IS NOT NULL
        AND "shortage_item_count" > 0
        AND "shortage_unit_count" IS NOT NULL
        AND "shortage_unit_count" >= "shortage_item_count")
    );
CREATE INDEX IF NOT EXISTS
  "seller_suborders_seller_shortage_idx"
  ON "seller_suborders" ("seller_id", "shortage_reported_at");
