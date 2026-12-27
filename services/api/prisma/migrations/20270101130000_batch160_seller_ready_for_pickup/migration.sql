-- الدفعة 160: إشارة جاهزية البائع للاستلام
-- بعد التعبئة وقبل تسليم الطرود/استلام الشحنة.
-- إشارة تشغيل للإدارة والسائق المعيّن المقبول؛
-- لا تعيين سائق ولا تغيير حالة أو مخزون أو مال.
ALTER TABLE "seller_suborders"
  ADD COLUMN "ready_for_pickup_at" TIMESTAMPTZ(6),
  ADD COLUMN "ready_for_pickup_by_user_id" TEXT;
ALTER TABLE "seller_suborders"
  ADD CONSTRAINT "seller_suborders_ready_shape"
    CHECK (
      ("ready_for_pickup_at" IS NULL
        AND "ready_for_pickup_by_user_id" IS NULL)
      OR ("ready_for_pickup_at" IS NOT NULL
        AND "ready_for_pickup_by_user_id" IS NOT NULL
        AND length(btrim("ready_for_pickup_by_user_id")) > 0)
    );
CREATE INDEX IF NOT EXISTS
  "seller_suborders_seller_ready_idx"
  ON "seller_suborders" ("seller_id", "ready_for_pickup_at");
