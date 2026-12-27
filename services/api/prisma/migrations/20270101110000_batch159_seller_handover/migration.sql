-- الدفعة 159: تأكيد تسليم البائع طرود فرعيه
-- للسائق بعددها بعد التعبئة وقبل استلام الشحنة.
-- أعمدة تسليم ولقطة سائق وقيد شكل وفهرس.
-- سجل عهدة تشغيلي فقط؛ لا تغيير حالة شحنة
-- أو طلب أو مخزون أو مال.
ALTER TABLE "seller_suborders"
  ADD COLUMN "handed_over_at" TIMESTAMPTZ(6),
  ADD COLUMN "handed_over_by_user_id" TEXT,
  ADD COLUMN "handed_over_parcel_count" INTEGER,
  ADD COLUMN "handed_over_driver_user_id" TEXT;
ALTER TABLE "seller_suborders"
  ADD CONSTRAINT "seller_suborders_handover_shape"
    CHECK (
      ("handed_over_at" IS NULL
        AND "handed_over_by_user_id" IS NULL
        AND "handed_over_parcel_count" IS NULL
        AND "handed_over_driver_user_id" IS NULL)
      OR ("handed_over_at" IS NOT NULL
        AND "handed_over_by_user_id" IS NOT NULL
        AND length(btrim("handed_over_by_user_id")) > 0
        AND "handed_over_parcel_count" IS NOT NULL
        AND "handed_over_parcel_count" BETWEEN 1 AND 1000
        AND "handed_over_driver_user_id" IS NOT NULL
        AND length(btrim("handed_over_driver_user_id")) > 0)
    );
CREATE INDEX IF NOT EXISTS
  "seller_suborders_seller_handover_idx"
  ON "seller_suborders" ("seller_id", "handed_over_at");
