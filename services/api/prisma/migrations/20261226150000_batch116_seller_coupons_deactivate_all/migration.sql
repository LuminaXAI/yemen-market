-- الدفعة 116: تعطيل البائع كل كوبوناته النشطة
-- دفعة واحدة. فهرس جزئي لنطاق العملية (نشط
-- بائع مرتب بالرمز)؛ التدقيق القائم لكل كوبون.
CREATE INDEX "coupons_seller_active_code_idx"
    ON "coupons" ("owner_seller_id", "code")
    WHERE "owner_type" = 'seller' AND "is_active" = true;
