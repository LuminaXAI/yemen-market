-- الدفعة 19 (تكملة): مطالبة claimed انتقالية واحدة لكل عميل وكوبون.
-- الاستخدامات redeemed متعددة بحسب حدود العرض، والمحرَّرة released
-- لا تمنع إعادة الاستخدام؛ الفهرس الجزئي يحسم سباق صفَّي مطالبة
-- مباشرة كما كان القيد الفريد القديم قبل توسيع الحدود.
CREATE UNIQUE INDEX IF NOT EXISTS "coupon_redemptions_claimed_unique"
  ON "coupon_redemptions" ("customer_id", "coupon_code")
  WHERE "status" = 'claimed';
