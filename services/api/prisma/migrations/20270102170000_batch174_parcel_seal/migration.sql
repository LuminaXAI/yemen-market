-- الدفعة 174: رمز ختم طرود فرعي البائع بعد
-- التعبئة للتحقق عند التسليم؛ رمز فريد تشغيلي.
ALTER TABLE "seller_suborders"
  ADD COLUMN "parcel_seal_code" TEXT,
  ADD COLUMN "parcel_seal_updated_at" TIMESTAMPTZ(6),
  ADD COLUMN "parcel_seal_by_user_id" TEXT;
ALTER TABLE "seller_suborders"
  ADD CONSTRAINT "seller_suborders_parcel_seal_shape"
    CHECK (
      ("parcel_seal_code" IS NULL
        AND "parcel_seal_updated_at" IS NULL
        AND "parcel_seal_by_user_id" IS NULL)
      OR ("parcel_seal_code" ~ '^[A-Z0-9][A-Z0-9-]{3,31}$'
        AND "parcel_seal_updated_at" IS NOT NULL
        AND "parcel_seal_by_user_id" IS NOT NULL
        AND length(btrim("parcel_seal_by_user_id")) > 0)
    );
CREATE UNIQUE INDEX IF NOT EXISTS
  "seller_suborders_parcel_seal_code_key"
  ON "seller_suborders" ("parcel_seal_code")
  WHERE "parcel_seal_code" IS NOT NULL;
CREATE INDEX IF NOT EXISTS
  "seller_suborders_seller_parcel_seal_idx"
  ON "seller_suborders" ("seller_id", "parcel_seal_updated_at");
