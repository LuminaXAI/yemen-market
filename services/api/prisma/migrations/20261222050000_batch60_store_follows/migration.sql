-- الدفعة 60: متابعة متجر البائع وإشعارات المنتجات الجديدة داخلياً.
-- متابعة خاصة بعميل مسجل لمتجر نشط بلقطة أسماء لعرض «غير متاح»
-- بعد إيقاف البائع بلا تسريب حالي، وسجل تدقيق متابعة/إلغاء يدخل
-- الموحد بمصدر store_follow. مطالبة إشعار أول نشر على المنتج:
-- تُضبط ذرياً عند أول انتقال فعلي إلى published فقط، وتُعبَّأ
-- لكل منتج قائم قبل الدفعة 60 (بأقدم تدقيق نشر إن وجد وإلا
-- تاريخ الإنشاء) حتى لا يصل «جديد» بأثر رجعي ولا ثانياً بعد
-- إخفاء وإعادة نشر. الإشعار نفسه Outbox داخلي قائم؛ لا SMS/FCM.
CREATE TABLE "customer_store_follows" (
    "seq" SERIAL NOT NULL,
    "customer_id" TEXT NOT NULL,
    "seller_id" TEXT NOT NULL,
    "seller_name_ar" TEXT NOT NULL,
    "seller_name_en" TEXT NOT NULL DEFAULT '',
    "seller_slug" TEXT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "customer_store_follows_pkey"
        PRIMARY KEY ("customer_id", "seller_id")
);
CREATE UNIQUE INDEX "customer_store_follows_seq_key"
    ON "customer_store_follows"("seq");
CREATE INDEX "customer_store_follows_seller_idx"
    ON "customer_store_follows"("seller_id", "seq");
CREATE INDEX "customer_store_follows_customer_seq_idx"
    ON "customer_store_follows"("customer_id", "seq" DESC);
ALTER TABLE "customer_store_follows"
    ADD CONSTRAINT "customer_store_follows_customer_id_fkey"
    FOREIGN KEY ("customer_id") REFERENCES "users"("id")
    ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "customer_store_follows"
    ADD CONSTRAINT "customer_store_follows_seller_id_fkey"
    FOREIGN KEY ("seller_id") REFERENCES "sellers"("id")
    ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "customer_store_follow_audit_log" (
    "id" TEXT NOT NULL,
    "seq" SERIAL NOT NULL,
    "customer_id" TEXT NOT NULL,
    "seller_id_snapshot" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "customer_store_follow_audit_log_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "customer_store_follow_audit_log_action_check"
        CHECK ("action" IN ('store_followed', 'store_unfollowed'))
);
CREATE UNIQUE INDEX "customer_store_follow_audit_log_seq_key"
    ON "customer_store_follow_audit_log"("seq");
CREATE INDEX "customer_store_follow_audit_log_customer_seq_idx"
    ON "customer_store_follow_audit_log"("customer_id", "seq" DESC);
CREATE INDEX "customer_store_follow_audit_log_seller_seq_idx"
    ON "customer_store_follow_audit_log"("seller_id_snapshot", "seq" DESC);
ALTER TABLE "customer_store_follow_audit_log"
    ADD CONSTRAINT "customer_store_follow_audit_log_customer_id_fkey"
    FOREIGN KEY ("customer_id") REFERENCES "users"("id")
    ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "products"
    ADD COLUMN "new_product_alert_claimed_at" TIMESTAMPTZ(6);
UPDATE "products" p
SET "new_product_alert_claimed_at" = COALESCE(
    (SELECT MIN(a."at") FROM "product_audit_log" a
      WHERE a."product_id" = p."id" AND a."action" = 'published'),
    p."created_at"
);
