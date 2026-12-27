-- الدفعة 102: تعيين حد تنبيه المخزون المنخفض
-- لمتغيرات البائع جماعياً بكل-أو-لا-شيء وسبب ومفتاح
-- عدم تكرار اختياري (21 حد متغير واحد).
ALTER TABLE "product_bulk_operations"
  DROP CONSTRAINT "product_bulk_operations_action_valid";
ALTER TABLE "product_bulk_operations"
  ADD CONSTRAINT "product_bulk_operations_action_valid"
    CHECK ("action" IN ('hide','archive','restore','duplicate',
      'price_adjust_percent','stock_adjust_bulk',
      'price_set_absolute','stock_set_absolute',
      'threshold_set_bulk'));
ALTER TABLE "product_audit_log"
  DROP CONSTRAINT "product_audit_log_action_valid";
ALTER TABLE "product_audit_log"
  ADD CONSTRAINT "product_audit_log_action_valid"
  CHECK ("action" IN ('created', 'updated', 'published', 'unpublished',
    'suspended', 'unsuspended', 'deleted', 'duplicated', 'archived',
    'restored', 'bulk_hidden', 'variant_threshold_updated',
    'bulk_price_adjusted', 'bulk_stock_adjusted',
    'bulk_price_set', 'bulk_stock_set',
    'bulk_variant_threshold_set'));
