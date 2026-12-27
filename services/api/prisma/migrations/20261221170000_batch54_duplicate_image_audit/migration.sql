-- الدفعة 54: نسخ صور المنتج عند نسخ المنتج.
-- إجراء تدقيق صورة جديد 'duplicated' ونص بديل إنجليزي اختياري
-- يُنسخ مع الصورة كما يُنسخ العربي. لا بيانات تُخترع: alt_en
-- فارغ للصور القائمة حتى يكتبه البائع فعلياً.
ALTER TABLE "product_images" ADD COLUMN "alt_en" TEXT;
ALTER TABLE "product_image_audit_log"
  DROP CONSTRAINT "product_image_audit_log_action_check";
ALTER TABLE "product_image_audit_log"
  ADD CONSTRAINT "product_image_audit_log_action_check"
    CHECK ("action" IN ('upload_intent','uploaded','attached','reordered','deleted','delete_failed','file_deleted','cleanup_deleted','product_deleted','duplicated'));
-- سجل عدم تكرار النسخ يعيد استخدام جدول العمليات الجماعية.
ALTER TABLE "product_bulk_operations"
  DROP CONSTRAINT "product_bulk_operations_action_valid";
ALTER TABLE "product_bulk_operations"
  ADD CONSTRAINT "product_bulk_operations_action_valid"
    CHECK ("action" IN ('hide','archive','restore','duplicate'));
