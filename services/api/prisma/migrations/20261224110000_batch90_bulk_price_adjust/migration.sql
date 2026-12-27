-- الدفعة 90: تعديل أسعار منتجات البائع جماعياً بنسبة
-- (نقاط أساس) بكل-أو-لا-شيء وسبب ومفتاح عدم تكرار.
ALTER TABLE "product_bulk_operations"
  DROP CONSTRAINT "product_bulk_operations_action_valid";
ALTER TABLE "product_bulk_operations"
  ADD CONSTRAINT "product_bulk_operations_action_valid"
    CHECK ("action" IN ('hide','archive','restore','duplicate',
      'price_adjust_percent'));
ALTER TABLE "product_audit_log"
  DROP CONSTRAINT "product_audit_log_action_valid";
ALTER TABLE "product_audit_log"
  ADD CONSTRAINT "product_audit_log_action_valid"
  CHECK ("action" IN ('created', 'updated', 'published', 'unpublished',
    'suspended', 'unsuspended', 'deleted', 'duplicated', 'archived',
    'restored', 'bulk_hidden', 'variant_threshold_updated',
    'bulk_price_adjusted'));
