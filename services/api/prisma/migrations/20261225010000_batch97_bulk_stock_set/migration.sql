-- الدفعة 97: تعيين مخزون متغيرات البائع جماعياً بقيمة
-- مطلقة لكل متغير بكل-أو-لا-شيء وسبب ومفتاح عدم
-- تكرار اختياري (الدفعة 91 دلتا فقط).
ALTER TABLE "product_bulk_operations"
  DROP CONSTRAINT "product_bulk_operations_action_valid";
ALTER TABLE "product_bulk_operations"
  ADD CONSTRAINT "product_bulk_operations_action_valid"
    CHECK ("action" IN ('hide','archive','restore','duplicate',
      'price_adjust_percent','stock_adjust_bulk',
      'price_set_absolute','stock_set_absolute'));
ALTER TABLE "product_audit_log"
  DROP CONSTRAINT "product_audit_log_action_valid";
ALTER TABLE "product_audit_log"
  ADD CONSTRAINT "product_audit_log_action_valid"
  CHECK ("action" IN ('created', 'updated', 'published', 'unpublished',
    'suspended', 'unsuspended', 'deleted', 'duplicated', 'archived',
    'restored', 'bulk_hidden', 'variant_threshold_updated',
    'bulk_price_adjusted', 'bulk_stock_adjusted',
    'bulk_price_set', 'bulk_stock_set'));
