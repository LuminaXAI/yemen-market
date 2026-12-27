-- الدفعة 63: مشاركة خاصة لقائمة تسوق محفوظة برابط منتهٍ قابل
-- للإلغاء والتدوير. الرابط الخام عشوائي قوي يظهر مرة واحدة عند
-- الإنشاء/التدوير فقط؛ الجدول يحفظ بصمة SHA-256 وحدها لا الخام.
-- انتهاء محدود تشغيلياً في الخدمة (1-30 يوماً، افتراضي 7) وحد
-- روابط نشطة لكل قائمة، وإلغاء فوري، وتدوير يبدّل البصمة ذرياً
-- في الصف نفسه فيبطل القديم. لا Seed بروابط مشاركة.
CREATE TABLE "customer_saved_list_share_links" (
    "id" TEXT NOT NULL,
    "seq" SERIAL NOT NULL,
    "list_id" TEXT NOT NULL,
    "customer_id" TEXT NOT NULL,
    "token_hash" TEXT NOT NULL,
    "expires_at" TIMESTAMPTZ(6) NOT NULL,
    "revoked_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "customer_saved_list_share_links_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "customer_saved_list_share_links_hash_check"
        CHECK (char_length("token_hash") = 64
               AND "token_hash" ~ '^[0-9a-f]{64}$'),
    CONSTRAINT "customer_saved_list_share_links_expiry_check"
        CHECK ("expires_at" > "created_at"),
    CONSTRAINT "customer_saved_list_share_links_revoked_check"
        CHECK ("revoked_at" IS NULL OR "revoked_at" >= "created_at")
);
CREATE UNIQUE INDEX "customer_saved_list_share_links_seq_key"
    ON "customer_saved_list_share_links"("seq");
CREATE UNIQUE INDEX "customer_saved_list_share_links_token_hash_key"
    ON "customer_saved_list_share_links"("token_hash");
CREATE INDEX "customer_saved_list_share_links_list_state_idx"
    ON "customer_saved_list_share_links"("list_id", "revoked_at", "expires_at");
CREATE INDEX "customer_saved_list_share_links_customer_seq_idx"
    ON "customer_saved_list_share_links"("customer_id", "seq" DESC);
ALTER TABLE "customer_saved_list_share_links"
    ADD CONSTRAINT "customer_saved_list_share_links_list_id_fkey"
    FOREIGN KEY ("list_id") REFERENCES "customer_saved_lists"("id")
    ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "customer_saved_list_share_links"
    ADD CONSTRAINT "customer_saved_list_share_links_customer_id_fkey"
    FOREIGN KEY ("customer_id") REFERENCES "users"("id")
    ON DELETE CASCADE ON UPDATE CASCADE;

-- أفعال مشاركة/نسخ جديدة في سجل عمليات القوائم (تدقيق موحد
-- بمصدر saved_list) بلا رابط خام أو بصمة كاملة في النتيجة.
ALTER TABLE "customer_saved_list_operations"
    DROP CONSTRAINT "customer_saved_list_operations_action_check";
ALTER TABLE "customer_saved_list_operations"
    ADD CONSTRAINT "customer_saved_list_operations_action_check"
    CHECK ("action" IN (
        'list_created', 'list_renamed', 'list_deleted',
        'item_added', 'item_updated', 'item_removed',
        'item_moved', 'item_copied',
        'cart_saved_for_later', 'list_added_to_cart',
        'share_link_created', 'share_link_revoked',
        'share_link_rotated', 'shared_list_copied'
    ));
