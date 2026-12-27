-- الدفعة 62: حالة تنبيه انخفاض سعر سطر قائمة محفوظة.
-- آخر سعر فعلي أُرسل عنه تنبيه انخفاض لهذا السطر (أو طُولب
-- صامتاً عند تعبئة/انخفاض غير قابل للبيع)، وNULL يعني مسلّحاً:
-- انخفاض دون لقطة الحفظ يرسل، وانخفاض لاحق أدنى من آخر
-- مُنبّه يرسل، وارتفاع إلى اللقطة أو فوقها يعيد التسليح NULL.
ALTER TABLE "customer_saved_list_items"
  ADD COLUMN "price_drop_last_alerted_yer" INTEGER;

ALTER TABLE "customer_saved_list_items"
  ADD CONSTRAINT "customer_saved_list_items_price_drop_last_alerted_check"
  CHECK ("price_drop_last_alerted_yer" IS NULL
         OR "price_drop_last_alerted_yer" >= 0);

-- تعبئة آمنة بلا أثر رجعي: سطر قائم سعره الفعلي الحالي أدنى
-- من لقطة حفظه قبل الدفعة يُطالب صامتاً بسعره الحالي، فلا
-- إشعار عن انخفاض قديم؛ انخفاض جديد أدنى من سعر التعبئة أو
-- ارتفاع يعيد التسليح ثم انخفاض يرسل كالمعتاد.
UPDATE "customer_saved_list_items" AS item
SET "price_drop_last_alerted_yer" = product."price_yer" + variant."price_delta_yer"
FROM "products" AS product, "product_variants" AS variant
WHERE product."id" = item."product_id"
  AND variant."id" = item."variant_id"
  AND variant."product_id" = item."product_id"
  AND product."price_yer" + variant."price_delta_yer"
      < item."unit_price_at_add_yer";
