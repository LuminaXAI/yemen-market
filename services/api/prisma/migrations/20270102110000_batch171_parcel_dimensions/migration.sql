-- الدفعة 171: إعلان البائع وزن طرود فرعيه
-- الكلي وأبعاد أكبر طرد بعد التعبئة؛ لا رسم وزن.
ALTER TABLE "seller_suborders"
  ADD COLUMN "parcel_weight_grams" INTEGER,
  ADD COLUMN "parcel_length_cm" INTEGER,
  ADD COLUMN "parcel_width_cm" INTEGER,
  ADD COLUMN "parcel_height_cm" INTEGER,
  ADD COLUMN "parcel_dimensions_updated_at" TIMESTAMPTZ(6),
  ADD COLUMN "parcel_dimensions_by_user_id" TEXT;
ALTER TABLE "seller_suborders"
  ADD CONSTRAINT "seller_suborders_parcel_dimensions_shape"
    CHECK (
      ("parcel_weight_grams" IS NULL
        AND "parcel_length_cm" IS NULL
        AND "parcel_width_cm" IS NULL
        AND "parcel_height_cm" IS NULL
        AND "parcel_dimensions_updated_at" IS NULL
        AND "parcel_dimensions_by_user_id" IS NULL)
      OR ("parcel_weight_grams" BETWEEN 1 AND 200000
        AND "parcel_length_cm" BETWEEN 1 AND 300
        AND "parcel_width_cm" BETWEEN 1 AND 300
        AND "parcel_height_cm" BETWEEN 1 AND 300
        AND "parcel_dimensions_updated_at" IS NOT NULL
        AND "parcel_dimensions_by_user_id" IS NOT NULL
        AND length(btrim("parcel_dimensions_by_user_id")) > 0)
    );
CREATE INDEX IF NOT EXISTS
  "seller_suborders_seller_parcel_dims_idx"
  ON "seller_suborders" ("seller_id", "parcel_dimensions_updated_at");
