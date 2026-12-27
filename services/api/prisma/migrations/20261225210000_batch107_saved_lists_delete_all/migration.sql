-- الدفعة 107: حذف كل قوائم العميل المحفوظة غير
-- الافتراضية بتدقيق بعدّادات وعدم تكرار عند
-- الفراغ، والافتراضية محمية. فهرس جزئي لنطاق
-- العملية وحده: قوائم غير افتراضية لعميل.
CREATE INDEX IF NOT EXISTS
  "customer_saved_lists_customer_non_default_idx"
  ON "customer_saved_lists" ("customer_id")
  WHERE "is_default" = false;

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
        'lists_deleted_all'
    ));
