-- الدفعة 126: تفعيل الإدارة كل كوبونات
-- المنصة المعطَّلة دفعة واحدة. فهرس جزئي
-- لنطاق العملية (معطَّل إدارة مرتب
-- بالرمز)؛ التدقيق القائم لكل كوبون.
CREATE INDEX "coupons_admin_inactive_code_idx"
    ON "coupons" ("code")
    WHERE "owner_type" = 'admin' AND "is_active" = false;
