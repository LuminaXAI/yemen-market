-- الدفعة 15: درجة أولوية القاعدة المطبقة داخل لقطة الطلب،
-- حتى تبقى فاتورة الطلب القديم مفسّرة بعد تعديل الجدول.
ALTER TABLE "orders"
  ADD COLUMN "delivery_fee_priority_tier" INTEGER;

ALTER TABLE "orders"
  ADD CONSTRAINT "orders_delivery_fee_priority_tier_check"
  CHECK ("delivery_fee_priority_tier" IS NULL
    OR "delivery_fee_priority_tier" BETWEEN 1 AND 13);
