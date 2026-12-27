-- الدفعة 128: نسخ قائمة محفوظة كاملة إلى المقارنة.
-- توسيع قيد فعل تدقيق القوائم بالفعل الجديد.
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
        'share_links_revoked_all',
        'saved_list_copied_to_favorites',
        'cart_copied_to_favorites',
        'compare_copied_to_favorites',
        'recently_viewed_copied_to_favorites',
        'favorites_copied_to_compare',
        'cart_copied_to_compare',
        'recently_viewed_copied_to_compare',
        'saved_list_copied_to_compare'
    ));
