-- الدفعة 123: تعطيل الإدارة كل كوبونات
-- المنصة النشطة دفعة واحدة. فهرس جزئي
-- لنطاق العملية (نشط إدارة مرتب بالرمز)؛
-- التدقيق القائم لكل كوبون.
CREATE INDEX "coupons_admin_active_code_idx"
    ON "coupons" ("code")
    WHERE "owner_type" = 'admin' AND "is_active" = true;
