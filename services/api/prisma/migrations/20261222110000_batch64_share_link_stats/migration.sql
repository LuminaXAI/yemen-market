-- الدفعة 64: إحصاءات مجملة لروابط مشاركة القوائم المحفوظة
-- وإشعار مالك عند النسخ. عدّادات فقط بلا هوية زائر/ناسخ:
-- لا اسم ولا هاتف ولا معرّف ولا IP ولا بصمة جهاز تُحفظ.
-- الصفوف القائمة تبدأ من صفر بلا ادعاء أثر رجعي لما قبل الدفعة.
ALTER TABLE "customer_saved_list_share_links"
    ADD COLUMN "preview_count" INTEGER NOT NULL DEFAULT 0,
    ADD COLUMN "copy_count" INTEGER NOT NULL DEFAULT 0,
    ADD COLUMN "last_previewed_at" TIMESTAMPTZ(6),
    ADD COLUMN "last_copied_at" TIMESTAMPTZ(6),
    ADD COLUMN "last_copy_notified_at" TIMESTAMPTZ(6);
ALTER TABLE "customer_saved_list_share_links"
    ADD CONSTRAINT "customer_saved_list_share_links_counts_check"
        CHECK ("preview_count" >= 0 AND "copy_count" >= 0),
    ADD CONSTRAINT "customer_saved_list_share_links_preview_at_check"
        CHECK (("preview_count" = 0) = ("last_previewed_at" IS NULL)),
    ADD CONSTRAINT "customer_saved_list_share_links_copy_at_check"
        CHECK (("copy_count" = 0) = ("last_copied_at" IS NULL)),
    ADD CONSTRAINT "customer_saved_list_share_links_notified_check"
        CHECK ("last_copy_notified_at" IS NULL
               OR "last_copied_at" IS NOT NULL);
