-- الدفعة 28 (مواصفة تفصيلية): تدقيق وصول/تصدير التقارير الحساسة
-- بفاعل وفلاتر منقّاة ووقت، وفهارس فترات تقارير طويلة. لا بيانات
-- عميل حساسة في سجل التدقيق: فلاتر معروفة فقط تُحفظ من التطبيق.
CREATE TABLE "report_audit_logs" (
    "id" TEXT NOT NULL,
    "seq" SERIAL NOT NULL,
    "actor_user_id" TEXT NOT NULL,
    "actor_role" TEXT NOT NULL,
    "admin_role" TEXT,
    "action" TEXT NOT NULL,
    "report_kind" TEXT NOT NULL,
    "filters" JSONB NOT NULL DEFAULT '{}',
    "row_count" INTEGER,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "report_audit_logs_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "report_audit_logs_action_check"
        CHECK ("action" IN ('report_view', 'report_export')),
    CONSTRAINT "report_audit_logs_actor_role_check"
        CHECK ("actor_role" IN ('seller', 'driver', 'admin'))
);
CREATE UNIQUE INDEX "report_audit_logs_seq_key" ON "report_audit_logs"("seq");
CREATE INDEX "report_audit_logs_actor_created_idx" ON "report_audit_logs"("actor_user_id", "created_at");
CREATE INDEX "report_audit_logs_kind_created_idx" ON "report_audit_logs"("report_kind", "created_at");
ALTER TABLE "report_audit_logs"
    ADD CONSTRAINT "report_audit_logs_actor_user_id_fkey"
    FOREIGN KEY ("actor_user_id") REFERENCES "users"("id")
    ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE INDEX "order_items_seller_created_idx" ON "order_items"("seller_id", "created_at");
CREATE INDEX "orders_created_gov_district_idx" ON "orders"("created_at", "governorate_code", "district_code");
CREATE INDEX "stock_movements_seller_created_idx" ON "stock_movements"("seller_id", "created_at");
CREATE INDEX "financial_ledger_seller_created_idx" ON "financial_ledger_entries"("seller_id", "created_at");
CREATE INDEX "financial_ledger_driver_created_idx" ON "financial_ledger_entries"("driver_user_id", "created_at");
CREATE INDEX "product_reviews_seller_created_idx" ON "product_reviews"("seller_id", "created_at");
CREATE INDEX "disputes_seller_created_idx" ON "disputes"("seller_id", "created_at");
CREATE INDEX "return_requests_seller_created_idx" ON "return_requests"("seller_id", "created_at");
CREATE INDEX "refunds_seller_created_idx" ON "refunds"("seller_id", "created_at");
CREATE INDEX "return_pickup_tasks_driver_created_idx" ON "return_pickup_tasks"("driver_user_id", "created_at");
