-- الدفعة 110: إلغاء كل روابط مشاركة قوائم العميل
-- مع بقاء القوائم وأسطرها وعدّادات الروابط
-- التاريخية، وتدقيق بعدّادات فقط. فهرس جزئي
-- لنطاق العملية وحده: روابط غير ملغاة لعميل.

CREATE INDEX IF NOT EXISTS
  "customer_saved_list_share_links_customer_unrevoked_idx"
  ON "customer_saved_list_share_links" ("customer_id")
  WHERE "revoked_at" IS NULL;

ALTER TABLE "customer_saved_list_operations"
    DROP CONSTRAINT "customer_saved_list_operations_action_check",
    ADD CONSTRAINT "customer_saved_list_operations_action_check"
    CHECK ("action" IN (
        'list_created', 'list_renamed', 'list_deleted',
        'item_added', 'item_updated', 'item_removed',
        'item_moved', 'item_copied',
        'cart_saved_for_later', 'list_added_to_cart',
        'share_link_created', 'share_link_revoked',
        'share_link_rotated', 'shared_list_copied',
        'list_exported', 'list_duplicated', 'list_merged',
        'favorites_copied_to_list', 'favorites_cleared',
        'cart_copied_to_list', 'compare_copied_to_list',
        'compare_added_to_cart', 'favorites_added_to_cart',
        'lists_deleted_all',
        'recently_viewed_added_to_cart',
        'recently_viewed_copied_to_list',
        'share_links_revoked_all'
    ));
