-- الدفعة 156: تأكيد تعبئة البائع لطلبه الفرعي
-- بكميات مطابقة تماماً. أعمدة تعبئة وقيود شكل
-- وفهرس بائع/وقت تعبئة. سجل تشغيلي فقط؛
-- لا بوابة إلزامية لتعيين السائق في هذه الدفعة.
ALTER TABLE "seller_suborders"
  ADD COLUMN "packed_at" TIMESTAMPTZ(6),
  ADD COLUMN "packed_by_user_id" TEXT,
  ADD COLUMN "packed_item_count" INTEGER,
  ADD COLUMN "packed_unit_count" INTEGER;
ALTER TABLE "seller_suborders"
  ADD CONSTRAINT "seller_suborders_packing_shape"
    CHECK (
      ("packed_at" IS NULL
        AND "packed_by_user_id" IS NULL
        AND "packed_item_count" IS NULL
        AND "packed_unit_count" IS NULL)
      OR ("packed_at" IS NOT NULL
        AND "packed_by_user_id" IS NOT NULL
        AND length(btrim("packed_by_user_id")) > 0
        AND "packed_item_count" IS NOT NULL
        AND "packed_item_count" > 0
        AND "packed_unit_count" IS NOT NULL
        AND "packed_unit_count" >= "packed_item_count")
    );
CREATE INDEX IF NOT EXISTS
  "seller_suborders_seller_packed_idx"
  ON "seller_suborders" ("seller_id", "packed_at");
