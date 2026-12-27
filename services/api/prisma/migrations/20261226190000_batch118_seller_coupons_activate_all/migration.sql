-- الدفعة 118: تفعيل البائع كل كوبوناته
-- المعطَّلة دفعة واحدة. فهرس جزئي لنطاق
-- العملية (معطَّل بائع مرتب بالرمز)؛
-- التدقيق القائم لكل كوبون.
CREATE INDEX "coupons_seller_inactive_code_idx"
    ON "coupons" ("owner_seller_id", "code")
    WHERE "owner_type" = 'seller' AND "is_active" = false;
