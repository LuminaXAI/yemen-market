-- الدفعة 20: استلام الإرجاعات ميدانياً وفحص البائع.
-- مهمة سائق بموعد ونافذة ورمز عميل منفصل (بصمة + نص مشفّر)،
-- تجميد مستحق بائع مرتبط بالإرجاع، رسم استلام بلقطة الطلب
-- ومتحمله بتسوية مرة واحدة، وكميات فحص صالح/تالف/ناقص/إضافي.
-- لا قيم أو سياسات أو بيانات حقيقية جديدة مزروعة؛ الإرجاعات
-- القائمة تبقى بلا رسم استلام رجعي (not_set) حتى تعيين جديد.

ALTER TABLE "return_requests"
  ADD COLUMN "payable_id" TEXT,
  ADD COLUMN "frozen_yer" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "paid_at_risk_yer" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "pickup_fee_amount_yer" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "pickup_fee_bearer" TEXT,
  ADD COLUMN "pickup_fee_settlement_method" TEXT,
  ADD COLUMN "pickup_fee_settlement_status" TEXT NOT NULL DEFAULT 'not_set',
  ADD COLUMN "pickup_fee_collected_yer" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "pickup_fee_remaining_yer" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "pickup_fee_driver_user_id" TEXT,
  ADD COLUMN "pickup_fee_settled_at" TIMESTAMPTZ(6),
  ADD COLUMN "pickup_fee_remitted_at" TIMESTAMPTZ(6),
  ADD COLUMN "handover_type" TEXT,
  ADD COLUMN "handed_over_at" TIMESTAMPTZ(6),
  ADD COLUMN "seller_received_by_user_id" TEXT,
  ADD COLUMN "seller_received_at" TIMESTAMPTZ(6);
ALTER TABLE "return_requests"
  ADD CONSTRAINT "return_requests_payable_id_fkey"
    FOREIGN KEY ("payable_id") REFERENCES "seller_payables"("id")
    ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "return_requests_pickup_fee_amounts"
    CHECK ("frozen_yer" >= 0 AND "paid_at_risk_yer" >= 0
      AND "pickup_fee_amount_yer" >= 0
      AND "pickup_fee_collected_yer" >= 0
      AND "pickup_fee_remaining_yer" >= 0
      AND "pickup_fee_collected_yer" <= "pickup_fee_amount_yer"
      AND "pickup_fee_remaining_yer" <= "pickup_fee_amount_yer"),
  ADD CONSTRAINT "return_requests_pickup_fee_bearer_valid"
    CHECK ("pickup_fee_bearer" IS NULL
      OR "pickup_fee_bearer" IN ('customer', 'seller', 'platform')),
  ADD CONSTRAINT "return_requests_pickup_fee_method_valid"
    CHECK ("pickup_fee_settlement_method" IS NULL
      OR "pickup_fee_settlement_method" IN
        ('cash_at_pickup', 'deduct_from_refund', 'seller_payable', 'platform_cost', 'no_fee')),
  ADD CONSTRAINT "return_requests_pickup_fee_status_valid"
    CHECK ("pickup_fee_settlement_status" IN
      ('not_set', 'pending', 'cash_collected_by_driver', 'cash_remitted',
       'deduction_pending', 'deducted_from_refund', 'partially_deducted',
       'charged_to_seller', 'platform_cost', 'no_fee')),
  ADD CONSTRAINT "return_requests_handover_type_valid"
    CHECK ("handover_type" IS NULL
      OR "handover_type" IN ('seller', 'warehouse', 'inspection_center'));

ALTER TABLE "return_items"
  ADD COLUMN "restockable_quantity" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "damaged_quantity" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "missing_quantity" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "needs_inspection_quantity" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "inspected_by_user_id" TEXT,
  ADD COLUMN "inspected_by_role" TEXT;
-- ترحيل فحص قائم إلى الكميات الجديدة بلا تغيير مخزون أو حالة.
UPDATE "return_items" SET
  "restockable_quantity" = CASE WHEN "inspection_status" = 'restockable'
    THEN "received_quantity" ELSE 0 END,
  "damaged_quantity" = CASE WHEN "inspection_status" = 'damaged'
    THEN "received_quantity" ELSE 0 END,
  "needs_inspection_quantity" = CASE
    WHEN "inspection_status" = 'needs_further_inspection'
    THEN "received_quantity" ELSE 0 END;
ALTER TABLE "return_items"
  ADD CONSTRAINT "return_items_inspection_quantities"
    CHECK ("restockable_quantity" >= 0 AND "damaged_quantity" >= 0
      AND "missing_quantity" >= 0 AND "needs_inspection_quantity" >= 0
      AND "restocked_quantity" >= 0
      AND "restocked_quantity" <= "restockable_quantity"
      AND "restockable_quantity" + "damaged_quantity"
        + "missing_quantity" + "needs_inspection_quantity" <= "quantity");

ALTER TABLE "refunds"
  ADD COLUMN "pickup_fee_deducted_yer" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "refunds"
  ADD CONSTRAINT "refunds_pickup_fee_deducted_nonnegative"
    CHECK ("pickup_fee_deducted_yer" >= 0);

CREATE TABLE "return_pickup_tasks" (
  "id" TEXT NOT NULL,
  "seq" SERIAL NOT NULL,
  "return_id" TEXT NOT NULL,
  "driver_user_id" TEXT NOT NULL,
  "assigned_by_user_id" TEXT NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'assigned',
  "attempt_number" INTEGER NOT NULL DEFAULT 1,
  "scheduled_from" TIMESTAMPTZ(6) NOT NULL,
  "scheduled_to" TIMESTAMPTZ(6) NOT NULL,
  "assignment_note" TEXT,
  "accepted_at" TIMESTAMPTZ(6),
  "rejected_at" TIMESTAMPTZ(6),
  "rejection_reason" TEXT,
  "on_the_way_at" TIMESTAMPTZ(6),
  "arrived_at" TIMESTAMPTZ(6),
  "failed_at" TIMESTAMPTZ(6),
  "failure_reason" TEXT,
  "collected_at" TIMESTAMPTZ(6),
  "collected_by_user_id" TEXT,
  "collection_method" TEXT,
  "external_condition" JSONB NOT NULL DEFAULT '[]',
  "handed_over_at" TIMESTAMPTZ(6),
  "handover_type" TEXT,
  "handover_note" TEXT,
  "cancelled_at" TIMESTAMPTZ(6),
  "cancel_reason" TEXT,
  "code_hash" TEXT NOT NULL,
  "code_ciphertext" TEXT NOT NULL,
  "code_attempts" INTEGER NOT NULL DEFAULT 0,
  "code_max_attempts" INTEGER NOT NULL DEFAULT 5,
  "code_version" INTEGER NOT NULL DEFAULT 1,
  "code_verified_at" TIMESTAMPTZ(6),
  "version" INTEGER NOT NULL DEFAULT 0,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "return_pickup_tasks_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "return_pickup_tasks_status_valid"
    CHECK ("status" IN ('assigned', 'accepted', 'rejected', 'on_the_way',
      'arrived', 'pickup_failed', 'collected',
      'delivered_to_inspection', 'cancelled')),
  CONSTRAINT "return_pickup_tasks_window_valid"
    CHECK ("scheduled_to" > "scheduled_from"),
  CONSTRAINT "return_pickup_tasks_attempt_positive"
    CHECK ("attempt_number" >= 1),
  CONSTRAINT "return_pickup_tasks_code_attempts"
    CHECK ("code_attempts" >= 0 AND "code_max_attempts" BETWEEN 1 AND 10
      AND "code_version" >= 1),
  CONSTRAINT "return_pickup_tasks_collection_method_valid"
    CHECK ("collection_method" IS NULL
      OR "collection_method" IN ('customer_code', 'admin_override')),
  CONSTRAINT "return_pickup_tasks_handover_type_valid"
    CHECK ("handover_type" IS NULL
      OR "handover_type" IN ('seller', 'warehouse', 'inspection_center'))
);
CREATE UNIQUE INDEX "return_pickup_tasks_seq_key"
  ON "return_pickup_tasks"("seq");
-- مهمة نشطة واحدة لكل إرجاع: يحسم سباق تعيينين متزامنين في القاعدة.
CREATE UNIQUE INDEX "return_pickup_tasks_one_active_per_return"
  ON "return_pickup_tasks"("return_id")
  WHERE "status" IN ('assigned', 'accepted', 'on_the_way', 'arrived',
    'pickup_failed', 'collected');
CREATE INDEX "return_pickup_tasks_return_id_seq_idx"
  ON "return_pickup_tasks"("return_id", "seq" DESC);
CREATE INDEX "return_pickup_tasks_driver_status_from_idx"
  ON "return_pickup_tasks"("driver_user_id", "status", "scheduled_from");
CREATE INDEX "return_pickup_tasks_status_from_idx"
  ON "return_pickup_tasks"("status", "scheduled_from");
ALTER TABLE "return_pickup_tasks"
  ADD CONSTRAINT "return_pickup_tasks_return_id_fkey"
    FOREIGN KEY ("return_id") REFERENCES "return_requests"("id")
    ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "return_pickup_tasks_driver_user_id_fkey"
    FOREIGN KEY ("driver_user_id") REFERENCES "users"("id")
    ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "financial_ledger_entries"
  ADD COLUMN "return_pickup_task_id" TEXT;
ALTER TABLE "financial_ledger_entries"
  ADD CONSTRAINT "financial_ledger_entries_return_pickup_task_id_fkey"
    FOREIGN KEY ("return_pickup_task_id")
    REFERENCES "return_pickup_tasks"("id")
    ON DELETE RESTRICT ON UPDATE CASCADE;
CREATE INDEX "financial_ledger_entries_return_pickup_task_idx"
  ON "financial_ledger_entries"("return_pickup_task_id", "seq");

-- توسيع قيود قائمة لحالات/أنواع الدفعة 20 دون كسر السلوك القديم.
ALTER TABLE "return_requests"
  DROP CONSTRAINT "return_requests_status_valid",
  DROP CONSTRAINT "return_requests_state_shape";
ALTER TABLE "return_requests"
  ADD CONSTRAINT "return_requests_status_valid" CHECK ("status" IN
    ('REQUESTED', 'APPROVED', 'REJECTED', 'PICKUP_PENDING', 'PICKED_UP',
     'RECEIVED', 'INSPECTED', 'COMPLETED', 'CANCELLED')),
  ADD CONSTRAINT "return_requests_state_shape" CHECK (
    ("status" = 'REQUESTED' AND "decided_at" IS NULL AND "received_at" IS NULL
      AND "completed_at" IS NULL AND "cancelled_at" IS NULL)
    OR ("status" IN ('APPROVED', 'PICKUP_PENDING') AND "decided_at" IS NOT NULL
      AND length(btrim("decision_reason")) >= 3 AND "received_at" IS NULL)
    OR ("status" = 'PICKED_UP' AND "decided_at" IS NOT NULL
      AND length(btrim("decision_reason")) >= 3)
    OR ("status" = 'REJECTED' AND "decided_at" IS NOT NULL
      AND length(btrim("decision_reason")) >= 3)
    OR ("status" = 'RECEIVED' AND "received_by_user_id" IS NOT NULL AND "received_at" IS NOT NULL)
    OR ("status" IN ('INSPECTED', 'COMPLETED') AND "received_at" IS NOT NULL
      AND "inspected_by_user_id" IS NOT NULL AND "inspected_at" IS NOT NULL)
    OR ("status" = 'CANCELLED' AND "cancelled_by_user_id" IS NOT NULL
      AND "cancelled_at" IS NOT NULL AND length(btrim("cancel_reason")) >= 3));

ALTER TABLE "return_items"
  DROP CONSTRAINT "return_items_inspection_valid",
  DROP CONSTRAINT "return_items_restock_shape";
ALTER TABLE "return_items"
  ADD CONSTRAINT "return_items_inspection_valid"
    CHECK ("inspection_status" IN
      ('pending', 'restockable', 'damaged', 'missing', 'mixed',
       'needs_further_inspection')),
  ADD CONSTRAINT "return_items_restock_shape" CHECK (
    "restocked_quantity" = 0
    OR "inspection_status" IN ('restockable', 'mixed'));

ALTER TABLE "evidence_files"
  DROP CONSTRAINT "evidence_files_entity_valid";
ALTER TABLE "evidence_files"
  ADD CONSTRAINT "evidence_files_entity_valid"
    CHECK ("entity_type" IN ('dispute', 'return', 'return_pickup'));

ALTER TABLE "after_sales_audit_log"
  DROP CONSTRAINT "after_sales_audit_log_entity_valid";
ALTER TABLE "after_sales_audit_log"
  ADD CONSTRAINT "after_sales_audit_log_entity_valid"
    CHECK ("entity_type" IN
      ('review', 'review_report', 'dispute', 'return', 'refund',
       'policy', 'evidence', 'return_pickup'));

ALTER TABLE "financial_ledger_entries"
  DROP CONSTRAINT "financial_ledger_entry_type_valid",
  DROP CONSTRAINT "financial_ledger_amount_shape",
  DROP CONSTRAINT "financial_ledger_source_shape";
ALTER TABLE "financial_ledger_entries"
  ADD CONSTRAINT "financial_ledger_entry_type_valid"
  CHECK ("entry_type" IN ('cod_collection', 'cod_settlement',
      'seller_gross_sale', 'platform_commission', 'seller_net_payable',
      'customer_refund_due', 'reversal',
      'manual_transfer_received', 'manual_transfer_refund_paid',
      'customer_refund_paid',
      'seller_payout_paid', 'seller_debit_due', 'seller_debit_repaid',
      'delivery_fee_seller_charge', 'delivery_fee_platform_cost',
      'platform_coupon_discount', 'platform_coupon_delivery_cost',
      'coupon_delivery_fee_seller_charge',
      'return_pickup_fee_cash_collected',
      'return_pickup_fee_cash_remitted',
      'return_pickup_fee_seller_charge',
      'return_pickup_fee_platform_cost',
      'return_pickup_fee_refund_deduction')),
  ADD CONSTRAINT "financial_ledger_amount_shape"
  CHECK (
    ("entry_type" IN ('cod_collection', 'seller_gross_sale',
        'seller_net_payable', 'customer_refund_due',
        'manual_transfer_received', 'seller_debit_due',
        'return_pickup_fee_cash_collected')
      AND "amount_yer" > 0 AND "reversal_of_id" IS NULL)
    OR ("entry_type" = 'platform_commission' AND "amount_yer" >= 0
      AND "reversal_of_id" IS NULL)
    OR ("entry_type" IN ('cod_settlement', 'delivery_fee_seller_charge',
        'delivery_fee_platform_cost', 'platform_coupon_discount',
        'platform_coupon_delivery_cost',
        'coupon_delivery_fee_seller_charge',
        'return_pickup_fee_cash_remitted',
        'return_pickup_fee_seller_charge',
        'return_pickup_fee_platform_cost',
        'return_pickup_fee_refund_deduction')
      AND "amount_yer" < 0 AND "reversal_of_id" IS NULL)
    OR ("entry_type" IN ('manual_transfer_refund_paid', 'customer_refund_paid',
        'seller_payout_paid', 'seller_debit_repaid')
      AND "amount_yer" < 0 AND "reversal_of_id" IS NOT NULL)
    OR ("entry_type" = 'reversal' AND "amount_yer" <> 0
      AND "reversal_of_id" IS NOT NULL)
  ),
  ADD CONSTRAINT "financial_ledger_source_shape"
  CHECK (
    ("entry_type" <> 'cod_collection' OR "collection_id" IS NOT NULL)
    AND ("entry_type" <> 'cod_settlement' OR "settlement_id" IS NOT NULL)
    AND ("entry_type" NOT IN ('seller_gross_sale', 'platform_commission',
        'seller_net_payable')
      OR ("order_id" IS NOT NULL AND "shipment_id" IS NOT NULL
        AND "seller_id" IS NOT NULL))
    AND ("entry_type" <> 'customer_refund_due'
      OR ("order_id" IS NOT NULL AND "customer_id" IS NOT NULL))
    AND ("entry_type" NOT IN ('manual_transfer_received',
        'manual_transfer_refund_paid')
      OR ("order_id" IS NOT NULL AND "customer_id" IS NOT NULL
        AND "payment_id" IS NOT NULL))
    AND ("entry_type" <> 'customer_refund_paid'
      OR ("order_id" IS NOT NULL AND "customer_id" IS NOT NULL
        AND "refund_id" IS NOT NULL))
    AND ("entry_type" NOT IN ('seller_payout_paid', 'seller_debit_repaid')
      OR ("seller_id" IS NOT NULL AND "seller_payable_id" IS NOT NULL
        AND "order_id" IS NOT NULL))
    AND ("entry_type" <> 'seller_debit_due'
      OR ("seller_id" IS NOT NULL AND "order_id" IS NOT NULL))
    AND ("entry_type" <> 'seller_payout_paid'
      OR "seller_settlement_id" IS NOT NULL)
    AND ("entry_type" <> 'delivery_fee_seller_charge'
      OR ("seller_id" IS NOT NULL AND "seller_payable_id" IS NOT NULL
        AND "order_id" IS NOT NULL AND "refund_id" IS NOT NULL))
    AND ("entry_type" <> 'delivery_fee_platform_cost'
      OR ("order_id" IS NOT NULL AND "refund_id" IS NOT NULL))
    AND ("entry_type" NOT IN ('platform_coupon_discount',
        'platform_coupon_delivery_cost')
      OR "order_id" IS NOT NULL)
    AND ("entry_type" <> 'coupon_delivery_fee_seller_charge'
      OR ("seller_id" IS NOT NULL AND "order_id" IS NOT NULL))
    AND ("entry_type" NOT IN ('return_pickup_fee_cash_collected',
        'return_pickup_fee_cash_remitted',
        'return_pickup_fee_seller_charge',
        'return_pickup_fee_platform_cost',
        'return_pickup_fee_refund_deduction')
      OR ("order_id" IS NOT NULL AND "return_id" IS NOT NULL))
    AND ("entry_type" <> 'return_pickup_fee_seller_charge'
      OR ("seller_id" IS NOT NULL AND "seller_payable_id" IS NOT NULL))
    AND ("entry_type" <> 'return_pickup_fee_refund_deduction'
      OR "refund_id" IS NOT NULL)
  );

-- هوية مبلغ الاسترداد مع خصم رسم الاستلام: الصافي = عناصر + رسم
-- توصيل مردود - رسم استلام مخصوم.
ALTER TABLE "refunds" DROP CONSTRAINT "refunds_delivery_fee_components_check";
ALTER TABLE "refunds"
  ADD CONSTRAINT "refunds_delivery_fee_components_check" CHECK (
    "delivery_fee_amount_yer" >= 0
    AND ("items_amount_yer" IS NULL OR "items_amount_yer" >= 0)
    AND ("items_amount_yer" IS NULL
      OR "amount_yer" = "items_amount_yer" + "delivery_fee_amount_yer"
        - "pickup_fee_deducted_yer")
    AND "pickup_fee_deducted_yer" >= 0
    AND ("delivery_fee_amount_yer" = 0
      OR "delivery_fee_bearer" IN ('seller', 'platform')));
