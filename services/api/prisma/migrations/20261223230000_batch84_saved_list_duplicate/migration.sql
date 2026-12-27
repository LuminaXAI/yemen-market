-- الدفعة 84: نسخ قائمة تسوق محفوظة كاملة يملكها العميل.
-- فعل تدقيق جديد في سجل عمليات القوائم؛ النسخة قائمة
-- جديدة غير افتراضية بلا روابط مشاركة منسوخة.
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
        'share_link_rotated', 'shared_list_copied',
        'list_exported', 'list_duplicated'
    ));
