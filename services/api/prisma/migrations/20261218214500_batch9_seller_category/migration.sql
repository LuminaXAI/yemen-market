-- الدفعة 9 (تكملة): تصنيف المتجر الرئيسي في طلب الانضمام والمتجر،
-- وفعل تدقيق «updated» لتعديل الطلب المعلق قبل القرار.
ALTER TABLE "seller_applications" ADD COLUMN "category_id" TEXT;
ALTER TABLE "sellers" ADD COLUMN "category_id" TEXT;

ALTER TABLE "seller_applications" ADD CONSTRAINT "seller_applications_category_id_fkey"
  FOREIGN KEY ("category_id") REFERENCES "categories"("id")
  ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "sellers" ADD CONSTRAINT "sellers_category_id_fkey"
  FOREIGN KEY ("category_id") REFERENCES "categories"("id")
  ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE INDEX "seller_applications_category_id_idx" ON "seller_applications"("category_id");
CREATE INDEX "sellers_category_id_idx" ON "sellers"("category_id");

ALTER TABLE "seller_application_audit_log"
  DROP CONSTRAINT "seller_application_audit_action_check",
  ADD CONSTRAINT "seller_application_audit_action_check"
    CHECK ("action" IN ('submitted', 'updated', 'approved', 'rejected', 'suspended', 'reactivated'));
