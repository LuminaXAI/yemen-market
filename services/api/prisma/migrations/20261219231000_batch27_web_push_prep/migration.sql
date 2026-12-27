-- الدفعة 27: تجهيز اشتراكات Web Push مستقلاً عن FCM. بنية حفظ
-- وإلغاء فقط؛ لا إرسال حقيقي قبل مفاتيح VAPID وخدمة إرسال واختبار
-- وصول فعلي. نقطة النهاية ومفاتيح الاشتراك لا تُعاد في الاستجابات.
CREATE TABLE "web_push_subscriptions" (
    "id" TEXT NOT NULL,
    "seq" SERIAL NOT NULL,
    "user_id" TEXT NOT NULL,
    "app_role" TEXT NOT NULL,
    "endpoint" TEXT NOT NULL,
    "endpoint_hash" TEXT NOT NULL,
    "p256dh" TEXT NOT NULL,
    "auth" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "last_seen_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "web_push_subscriptions_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "web_push_subscriptions_app_role_check"
        CHECK ("app_role" IN ('store', 'seller', 'driver', 'admin'))
);

CREATE UNIQUE INDEX "web_push_subscriptions_seq_key"
    ON "web_push_subscriptions"("seq");
CREATE UNIQUE INDEX "web_push_subscriptions_user_endpoint_key"
    ON "web_push_subscriptions"("user_id", "endpoint_hash");
CREATE INDEX "web_push_subscriptions_endpoint_idx"
    ON "web_push_subscriptions"("endpoint_hash");

ALTER TABLE "web_push_subscriptions"
    ADD CONSTRAINT "web_push_subscriptions_user_id_fkey"
    FOREIGN KEY ("user_id") REFERENCES "users"("id")
    ON DELETE CASCADE ON UPDATE CASCADE;
