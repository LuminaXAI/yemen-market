-- الدفعة 43: إعداد لغة فعلي لكل مستخدم مسجل (عربي RTL
-- افتراضياً، إنجليزي LTR اختياري) في الواجهات الأربع.
-- صف واحد لكل مستخدم، قيم مقيدة ar/en بقيد قاعدة، وإصدار
-- متزايد ومفتاح عدم تكرار أخير لآخر كتابة آمنة عند إعادة
-- الإرسال والتزامن. لا صف = الافتراضي العربي (لا بذرة
-- تفضيلات)، وحذف المستخدم يحذف تفضيله. الزائر يحفظ على
-- جهازه كوكي/محلياً غير حساس خارج هذه القاعدة.

CREATE TABLE "user_language_preferences" (
    "user_id" TEXT NOT NULL,
    "language" TEXT NOT NULL DEFAULT 'ar',
    "version" INTEGER NOT NULL DEFAULT 0,
    "last_idempotency_key" TEXT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "user_language_preferences_pkey" PRIMARY KEY ("user_id"),
    CONSTRAINT "user_language_preferences_language_valid"
        CHECK ("language" IN ('ar', 'en')),
    CONSTRAINT "user_language_preferences_version_valid"
        CHECK ("version" >= 0)
);

ALTER TABLE "user_language_preferences"
    ADD CONSTRAINT "user_language_preferences_user_id_fkey"
    FOREIGN KEY ("user_id") REFERENCES "users"("id")
    ON DELETE CASCADE ON UPDATE CASCADE;
