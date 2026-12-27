-- الدفعة 66: تصدير قائمة محفوظة CSV/طباعة للمالك وحده.
-- فعل تدقيق جديد في سجل عمليات القوائم؛ لا جدول ولا بيانات
-- جديدة، والتصدير لقطة قراءة لحظة الطلب بلا حجز أو طلب.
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
        'list_exported'
    ));
