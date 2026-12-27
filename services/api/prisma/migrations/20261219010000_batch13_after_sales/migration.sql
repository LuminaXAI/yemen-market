-- الدفعة 13: مراجعات ومنازعات وإرجاعات واستردادات منظمة.
-- مراجعة مشترٍ استلم فعلياً فقط وبلاغاتها، منازعة لكل بائع بحالات
-- حرفية وتجميد مستحق منفصل، إرجاع بعناصر وفحص ومخزون للصالح فقط،
-- واسترداد منفصل باعتماد وتنفيذ موثقين وبدفتر عكسي مرتبط بالأصل.
-- العمولة تبقى 0% افتراضاً صريحاً؛ لا رد آلي بنكي ولا حساب حقيقي.

ALTER TABLE "seller_payables" ADD COLUMN "frozen_yer" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "seller_payables" ADD COLUMN "refunded_yer" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "seller_payables" ADD COLUMN "refunded_gross_yer" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "seller_payables" ADD COLUMN "refunded_commission_yer" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "seller_payables" DROP CONSTRAINT "seller_payables_status_valid";
ALTER TABLE "seller_payables" ADD CONSTRAINT "seller_payables_status_valid"
  CHECK ("status" IN ('PENDING', 'AVAILABLE', 'HELD', 'FROZEN', 'PAID', 'REVERSED'));
ALTER TABLE "seller_payables" DROP CONSTRAINT "seller_payables_amounts_shape";
ALTER TABLE "seller_payables" ADD CONSTRAINT "seller_payables_amounts_shape"
  CHECK ("gross_yer" > 0 AND "commission_yer" >= 0
    AND "commission_yer" <= "gross_yer"
    AND "net_yer" = "gross_yer" - "commission_yer"
    AND "paid_yer" >= 0 AND "held_yer" >= 0 AND "frozen_yer" >= 0
    AND "refunded_yer" >= 0 AND "refunded_gross_yer" >= 0
    AND "refunded_commission_yer" >= 0
    AND "refunded_yer" = "refunded_gross_yer" - "refunded_commission_yer"
    AND "refunded_gross_yer" <= "gross_yer"
    AND "refunded_commission_yer" <= "commission_yer"
    AND "paid_yer" + "held_yer" + "frozen_yer" <= "net_yer"
    AND "held_yer" + "frozen_yer" + "refunded_yer" <= "net_yer"
    AND "currency" = 'YER'
    AND "commission_percent_bps" BETWEEN 0 AND 10000
    AND "commission_fixed_yer" >= 0);
ALTER TABLE "seller_payables" DROP CONSTRAINT "seller_payables_state_shape";
ALTER TABLE "seller_payables" ADD CONSTRAINT "seller_payables_state_shape"
  CHECK (
    ("status" = 'PENDING' AND "held_yer" = 0 AND "paid_yer" = 0
      AND "reversed_at" IS NULL)
    OR ("status" = 'AVAILABLE' AND "held_yer" = 0
      AND "paid_yer" < "net_yer" - "refunded_yer"
      AND "reversed_at" IS NULL)
    OR ("status" = 'HELD' AND "held_yer" > 0 AND "reversed_at" IS NULL)
    OR ("status" = 'FROZEN' AND "held_yer" = 0 AND "frozen_yer" > 0
      AND "paid_yer" + "frozen_yer" >= "net_yer" - "refunded_yer"
      AND "reversed_at" IS NULL)
    OR ("status" = 'PAID' AND "held_yer" = 0 AND "frozen_yer" = 0
      AND "paid_yer" >= "net_yer" - "refunded_yer" AND "paid_yer" > 0
      AND "refunded_yer" < "net_yer" AND "reversed_at" IS NULL)
    OR ("status" = 'REVERSED' AND "held_yer" = 0 AND "frozen_yer" = 0
      AND "reversed_at" IS NOT NULL
      AND length(btrim("reversal_reason")) >= 3)
  );

CREATE TABLE "product_reviews" (
    "id" TEXT NOT NULL, "seq" SERIAL NOT NULL,
    "customer_id" TEXT NOT NULL, "product_id" TEXT NOT NULL,
    "seller_id" TEXT NOT NULL, "order_id" TEXT NOT NULL,
    "order_item_id" TEXT NOT NULL, "rating" INTEGER NOT NULL,
    "comment" TEXT, "status" TEXT NOT NULL DEFAULT 'published',
    "edited_count" INTEGER NOT NULL DEFAULT 0,
    "hidden_by_user_id" TEXT, "hidden_reason" TEXT, "hidden_at" TIMESTAMPTZ(6),
    "version" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "product_reviews_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "product_reviews_rating_valid" CHECK ("rating" BETWEEN 1 AND 5),
    CONSTRAINT "product_reviews_status_valid" CHECK ("status" IN ('published', 'hidden')),
    CONSTRAINT "product_reviews_comment_shape" CHECK ("comment" IS NULL OR length(btrim("comment")) BETWEEN 1 AND 1000),
    CONSTRAINT "product_reviews_state_shape" CHECK (
      ("status" = 'published' AND "hidden_at" IS NULL AND "hidden_reason" IS NULL)
      OR ("status" = 'hidden' AND "hidden_by_user_id" IS NOT NULL
        AND "hidden_at" IS NOT NULL AND length(btrim("hidden_reason")) >= 3)),
    CONSTRAINT "product_reviews_version_nonnegative" CHECK ("version" >= 0 AND "edited_count" >= 0)
);
CREATE UNIQUE INDEX "product_reviews_seq_key" ON "product_reviews"("seq");
CREATE UNIQUE INDEX "product_reviews_customer_id_product_id_order_id_key"
  ON "product_reviews"("customer_id", "product_id", "order_id");
CREATE INDEX "product_reviews_product_id_status_seq_idx" ON "product_reviews"("product_id", "status", "seq" DESC);
CREATE INDEX "product_reviews_seller_id_status_seq_idx" ON "product_reviews"("seller_id", "status", "seq" DESC);
CREATE INDEX "product_reviews_customer_id_seq_idx" ON "product_reviews"("customer_id", "seq" DESC);

CREATE TABLE "review_reports" (
    "id" TEXT NOT NULL, "seq" SERIAL NOT NULL,
    "review_id" TEXT NOT NULL, "reporter_user_id" TEXT NOT NULL,
    "reporter_role" TEXT NOT NULL, "category" TEXT NOT NULL,
    "details" TEXT NOT NULL, "status" TEXT NOT NULL DEFAULT 'open',
    "decided_by_user_id" TEXT, "decided_at" TIMESTAMPTZ(6), "decision_reason" TEXT,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "review_reports_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "review_reports_category_valid" CHECK ("category" IN ('abusive', 'fake', 'other')),
    CONSTRAINT "review_reports_status_valid" CHECK ("status" IN ('open', 'actioned', 'dismissed')),
    CONSTRAINT "review_reports_details_shape" CHECK (length(btrim("details")) BETWEEN 3 AND 1000),
    CONSTRAINT "review_reports_state_shape" CHECK (
      ("status" = 'open' AND "decided_at" IS NULL)
      OR ("status" IN ('actioned', 'dismissed') AND "decided_by_user_id" IS NOT NULL
        AND "decided_at" IS NOT NULL AND length(btrim("decision_reason")) >= 3))
);
CREATE UNIQUE INDEX "review_reports_seq_key" ON "review_reports"("seq");
CREATE UNIQUE INDEX "review_reports_review_id_reporter_user_id_key"
  ON "review_reports"("review_id", "reporter_user_id");
CREATE INDEX "review_reports_status_seq_idx" ON "review_reports"("status", "seq" DESC);

CREATE TABLE "after_sales_policy" (
    "id" TEXT NOT NULL,
    "dispute_window_days" INTEGER NOT NULL DEFAULT 7,
    "return_window_days" INTEGER NOT NULL DEFAULT 7,
    "seller_response_hours" INTEGER NOT NULL DEFAULT 48,
    "excluded_category_ids" JSONB NOT NULL DEFAULT '[]',
    "excluded_product_ids" JSONB NOT NULL DEFAULT '[]',
    "updated_by_user_id" TEXT, "update_reason" TEXT,
    "version" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "after_sales_policy_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "after_sales_policy_windows_valid" CHECK (
      "dispute_window_days" BETWEEN 1 AND 90
      AND "return_window_days" BETWEEN 1 AND 90
      AND "seller_response_hours" BETWEEN 1 AND 720
      AND jsonb_typeof("excluded_category_ids") = 'array'
      AND jsonb_typeof("excluded_product_ids") = 'array')
);
INSERT INTO "after_sales_policy" ("id") VALUES ('default')
ON CONFLICT ("id") DO NOTHING;

CREATE TABLE "disputes" (
    "id" TEXT NOT NULL, "seq" SERIAL NOT NULL,
    "order_id" TEXT NOT NULL, "customer_id" TEXT NOT NULL,
    "seller_id" TEXT NOT NULL, "payable_id" TEXT,
    "category" TEXT NOT NULL, "reason" TEXT NOT NULL, "description" TEXT NOT NULL,
    "claimed_amount_yer" INTEGER, "currency" CHAR(3) NOT NULL DEFAULT 'YER',
    "status" TEXT NOT NULL DEFAULT 'OPEN',
    "frozen_yer" INTEGER NOT NULL DEFAULT 0,
    "paid_at_risk_yer" INTEGER NOT NULL DEFAULT 0,
    "response_due_at" TIMESTAMPTZ(6) NOT NULL,
    "outcome" TEXT, "decision_reason" TEXT,
    "decided_by_user_id" TEXT, "decided_at" TIMESTAMPTZ(6), "closed_at" TIMESTAMPTZ(6),
    "create_idempotency_key" TEXT, "version" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "disputes_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "disputes_category_valid" CHECK ("category" IN
      ('damaged', 'not_as_described', 'missing_item', 'not_delivered', 'payment', 'delivery')),
    CONSTRAINT "disputes_status_valid" CHECK ("status" IN
      ('OPEN', 'WAITING_CUSTOMER', 'WAITING_SELLER', 'UNDER_REVIEW', 'RESOLVED', 'REJECTED', 'CLOSED')),
    CONSTRAINT "disputes_amounts_shape" CHECK (
      ("claimed_amount_yer" IS NULL OR "claimed_amount_yer" > 0)
      AND "frozen_yer" >= 0 AND "paid_at_risk_yer" >= 0 AND "currency" = 'YER'),
    CONSTRAINT "disputes_text_shape" CHECK (
      length(btrim("reason")) BETWEEN 3 AND 200
      AND length(btrim("description")) BETWEEN 3 AND 2000),
    CONSTRAINT "disputes_outcome_valid" CHECK ("outcome" IS NULL OR "outcome" IN ('customer', 'seller')),
    CONSTRAINT "disputes_state_shape" CHECK (
      ("status" IN ('OPEN', 'WAITING_CUSTOMER', 'WAITING_SELLER', 'UNDER_REVIEW')
        AND "decided_at" IS NULL AND "closed_at" IS NULL)
      OR ("status" IN ('RESOLVED', 'REJECTED')
        AND "decided_by_user_id" IS NOT NULL AND "decided_at" IS NOT NULL
        AND length(btrim("decision_reason")) >= 3 AND "closed_at" IS NULL)
      OR ("status" = 'CLOSED' AND "closed_at" IS NOT NULL))
);
CREATE UNIQUE INDEX "disputes_seq_key" ON "disputes"("seq");
CREATE UNIQUE INDEX "disputes_create_idempotency_key_key" ON "disputes"("create_idempotency_key");
CREATE UNIQUE INDEX "disputes_one_open_per_order_seller_category"
  ON "disputes"("order_id", "seller_id", "category")
  WHERE "status" IN ('OPEN', 'WAITING_CUSTOMER', 'WAITING_SELLER', 'UNDER_REVIEW');
CREATE INDEX "disputes_customer_id_seq_idx" ON "disputes"("customer_id", "seq" DESC);
CREATE INDEX "disputes_seller_id_status_seq_idx" ON "disputes"("seller_id", "status", "seq" DESC);
CREATE INDEX "disputes_status_seq_idx" ON "disputes"("status", "seq" DESC);
CREATE INDEX "disputes_order_id_seller_id_idx" ON "disputes"("order_id", "seller_id");

CREATE TABLE "dispute_messages" (
    "id" TEXT NOT NULL, "seq" SERIAL NOT NULL,
    "dispute_id" TEXT NOT NULL, "author_user_id" TEXT NOT NULL,
    "author_role" TEXT NOT NULL, "kind" TEXT NOT NULL DEFAULT 'message',
    "body" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "dispute_messages_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "dispute_messages_kind_valid" CHECK ("kind" IN ('message', 'system', 'decision')),
    CONSTRAINT "dispute_messages_body_shape" CHECK (length(btrim("body")) BETWEEN 1 AND 2000)
);
CREATE UNIQUE INDEX "dispute_messages_seq_key" ON "dispute_messages"("seq");
CREATE INDEX "dispute_messages_dispute_id_seq_idx" ON "dispute_messages"("dispute_id", "seq");

CREATE TABLE "return_requests" (
    "id" TEXT NOT NULL, "seq" SERIAL NOT NULL,
    "order_id" TEXT NOT NULL, "customer_id" TEXT NOT NULL, "seller_id" TEXT NOT NULL,
    "reason_category" TEXT NOT NULL, "description" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'REQUESTED',
    "policy_window_days" INTEGER NOT NULL,
    "decided_by_user_id" TEXT, "decided_by_role" TEXT,
    "decided_at" TIMESTAMPTZ(6), "decision_reason" TEXT,
    "pickup_pending_at" TIMESTAMPTZ(6),
    "received_by_user_id" TEXT, "received_at" TIMESTAMPTZ(6),
    "inspected_by_user_id" TEXT, "inspected_at" TIMESTAMPTZ(6),
    "completed_at" TIMESTAMPTZ(6), "completion_reason" TEXT,
    "cancelled_by_user_id" TEXT, "cancelled_at" TIMESTAMPTZ(6), "cancel_reason" TEXT,
    "create_idempotency_key" TEXT, "version" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "return_requests_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "return_requests_category_valid" CHECK ("reason_category" IN
      ('damaged', 'not_as_described', 'missing_item', 'wrong_item', 'changed_mind', 'other')),
    CONSTRAINT "return_requests_status_valid" CHECK ("status" IN
      ('REQUESTED', 'APPROVED', 'REJECTED', 'PICKUP_PENDING', 'RECEIVED', 'INSPECTED', 'COMPLETED', 'CANCELLED')),
    CONSTRAINT "return_requests_text_shape" CHECK (length(btrim("description")) BETWEEN 3 AND 2000),
    CONSTRAINT "return_requests_state_shape" CHECK (
      ("status" = 'REQUESTED' AND "decided_at" IS NULL AND "received_at" IS NULL
        AND "completed_at" IS NULL AND "cancelled_at" IS NULL)
      OR ("status" IN ('APPROVED', 'PICKUP_PENDING') AND "decided_at" IS NOT NULL
        AND length(btrim("decision_reason")) >= 3 AND "received_at" IS NULL)
      OR ("status" = 'REJECTED' AND "decided_at" IS NOT NULL
        AND length(btrim("decision_reason")) >= 3)
      OR ("status" = 'RECEIVED' AND "received_by_user_id" IS NOT NULL AND "received_at" IS NOT NULL)
      OR ("status" IN ('INSPECTED', 'COMPLETED') AND "received_at" IS NOT NULL
        AND "inspected_by_user_id" IS NOT NULL AND "inspected_at" IS NOT NULL)
      OR ("status" = 'CANCELLED' AND "cancelled_by_user_id" IS NOT NULL
        AND "cancelled_at" IS NOT NULL AND length(btrim("cancel_reason")) >= 3))
);
CREATE UNIQUE INDEX "return_requests_seq_key" ON "return_requests"("seq");
CREATE UNIQUE INDEX "return_requests_create_idempotency_key_key" ON "return_requests"("create_idempotency_key");
CREATE INDEX "return_requests_customer_id_seq_idx" ON "return_requests"("customer_id", "seq" DESC);
CREATE INDEX "return_requests_seller_id_status_seq_idx" ON "return_requests"("seller_id", "status", "seq" DESC);
CREATE INDEX "return_requests_status_seq_idx" ON "return_requests"("status", "seq" DESC);
CREATE INDEX "return_requests_order_id_seller_id_idx" ON "return_requests"("order_id", "seller_id");

CREATE TABLE "return_items" (
    "id" TEXT NOT NULL, "seq" SERIAL NOT NULL,
    "return_id" TEXT NOT NULL, "order_item_id" TEXT NOT NULL,
    "product_id" TEXT NOT NULL, "variant_id" TEXT NOT NULL,
    "quantity" INTEGER NOT NULL, "unit_price_yer" INTEGER NOT NULL,
    "line_amount_yer" INTEGER NOT NULL,
    "received_quantity" INTEGER NOT NULL DEFAULT 0,
    "inspection_status" TEXT NOT NULL DEFAULT 'pending',
    "inspection_note" TEXT, "restocked_quantity" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "return_items_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "return_items_amounts_shape" CHECK (
      "quantity" > 0 AND "unit_price_yer" >= 0
      AND "line_amount_yer" = "quantity" * "unit_price_yer"
      AND "received_quantity" BETWEEN 0 AND "quantity"
      AND "restocked_quantity" BETWEEN 0 AND "received_quantity"),
    CONSTRAINT "return_items_inspection_valid" CHECK ("inspection_status" IN
      ('pending', 'restockable', 'damaged', 'needs_further_inspection')),
    CONSTRAINT "return_items_restock_shape" CHECK (
      "restocked_quantity" = 0 OR "inspection_status" = 'restockable')
);
CREATE UNIQUE INDEX "return_items_seq_key" ON "return_items"("seq");
CREATE UNIQUE INDEX "return_items_return_id_order_item_id_key" ON "return_items"("return_id", "order_item_id");
CREATE INDEX "return_items_order_item_id_idx" ON "return_items"("order_item_id");

CREATE TABLE "refunds" (
    "id" TEXT NOT NULL, "seq" SERIAL NOT NULL,
    "order_id" TEXT NOT NULL, "customer_id" TEXT NOT NULL, "seller_id" TEXT NOT NULL,
    "payable_id" TEXT, "return_id" TEXT, "dispute_id" TEXT, "payment_id" TEXT,
    "payment_method" TEXT NOT NULL, "amount_yer" INTEGER NOT NULL,
    "currency" CHAR(3) NOT NULL DEFAULT 'YER',
    "status" TEXT NOT NULL DEFAULT 'PENDING_APPROVAL', "reason" TEXT NOT NULL,
    "created_by_user_id" TEXT NOT NULL,
    "approved_by_user_id" TEXT, "approved_at" TIMESTAMPTZ(6), "approval_reason" TEXT,
    "rejected_by_user_id" TEXT, "rejected_at" TIMESTAMPTZ(6), "rejection_reason" TEXT,
    "executed_by_user_id" TEXT, "executed_at" TIMESTAMPTZ(6),
    "execution_method" TEXT, "execution_reference" TEXT, "execution_reason" TEXT,
    "version" INTEGER NOT NULL DEFAULT 0,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "refunds_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "refunds_method_valid" CHECK ("payment_method" IN ('cod', 'manual_transfer')),
    CONSTRAINT "refunds_status_valid" CHECK ("status" IN
      ('PENDING_APPROVAL', 'APPROVED', 'EXECUTED', 'REJECTED', 'CANCELLED')),
    CONSTRAINT "refunds_amount_shape" CHECK ("amount_yer" > 0 AND "currency" = 'YER'),
    CONSTRAINT "refunds_source_shape" CHECK (
      ("return_id" IS NOT NULL AND "dispute_id" IS NULL)
      OR ("return_id" IS NULL AND "dispute_id" IS NOT NULL)),
    CONSTRAINT "refunds_payment_shape" CHECK (
      ("payment_method" = 'manual_transfer' AND "payment_id" IS NOT NULL)
      OR ("payment_method" = 'cod' AND "payment_id" IS NULL)),
    CONSTRAINT "refunds_state_shape" CHECK (
      ("status" = 'PENDING_APPROVAL' AND "approved_at" IS NULL AND "executed_at" IS NULL)
      OR ("status" = 'APPROVED' AND "approved_by_user_id" IS NOT NULL
        AND "approved_at" IS NOT NULL AND length(btrim("approval_reason")) >= 3
        AND "executed_at" IS NULL)
      OR ("status" = 'EXECUTED' AND "approved_at" IS NOT NULL
        AND "executed_by_user_id" IS NOT NULL AND "executed_at" IS NOT NULL
        AND "execution_method" IN ('cash', 'transfer')
        AND length(btrim("execution_reference")) >= 3
        AND length(btrim("execution_reason")) >= 3)
      OR ("status" = 'REJECTED' AND "rejected_by_user_id" IS NOT NULL
        AND "rejected_at" IS NOT NULL AND length(btrim("rejection_reason")) >= 3)
      OR ("status" = 'CANCELLED'))
);
CREATE UNIQUE INDEX "refunds_seq_key" ON "refunds"("seq");
CREATE UNIQUE INDEX "refunds_one_active_per_return"
  ON "refunds"("return_id")
  WHERE "return_id" IS NOT NULL AND "status" IN ('PENDING_APPROVAL', 'APPROVED', 'EXECUTED');
CREATE UNIQUE INDEX "refunds_one_active_per_dispute"
  ON "refunds"("dispute_id")
  WHERE "dispute_id" IS NOT NULL AND "status" IN ('PENDING_APPROVAL', 'APPROVED', 'EXECUTED');
CREATE INDEX "refunds_order_id_seq_idx" ON "refunds"("order_id", "seq");
CREATE INDEX "refunds_customer_id_seq_idx" ON "refunds"("customer_id", "seq" DESC);
CREATE INDEX "refunds_seller_id_status_seq_idx" ON "refunds"("seller_id", "status", "seq" DESC);
CREATE INDEX "refunds_status_seq_idx" ON "refunds"("status", "seq" DESC);

CREATE TABLE "evidence_files" (
    "id" TEXT NOT NULL, "seq" SERIAL NOT NULL,
    "entity_type" TEXT NOT NULL, "entity_id" TEXT NOT NULL, "order_id" TEXT NOT NULL,
    "uploader_user_id" TEXT NOT NULL, "uploader_role" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'pending_upload',
    "declared_size_bytes" INTEGER NOT NULL, "declared_mime_type" TEXT NOT NULL,
    "storage_key" TEXT, "mime_type" TEXT, "size_bytes" INTEGER,
    "width" INTEGER, "height" INTEGER,
    "original_sha256" TEXT, "sha256" TEXT,
    "expires_at" TIMESTAMPTZ(6) NOT NULL, "uploaded_at" TIMESTAMPTZ(6),
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "evidence_files_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "evidence_files_entity_valid" CHECK ("entity_type" IN ('dispute', 'return')),
    CONSTRAINT "evidence_files_status_valid" CHECK ("status" IN
      ('pending_upload', 'uploaded', 'scan_rejected', 'expired_intent')),
    CONSTRAINT "evidence_files_shape" CHECK (
      "declared_size_bytes" > 0
      AND ("status" <> 'uploaded' OR ("storage_key" IS NOT NULL
        AND "mime_type" IS NOT NULL AND "size_bytes" > 0 AND "uploaded_at" IS NOT NULL)))
);
CREATE UNIQUE INDEX "evidence_files_seq_key" ON "evidence_files"("seq");
CREATE UNIQUE INDEX "evidence_files_storage_key_key" ON "evidence_files"("storage_key");
CREATE UNIQUE INDEX "evidence_files_entity_original_sha_key"
  ON "evidence_files"("entity_type", "entity_id", "original_sha256")
  WHERE "original_sha256" IS NOT NULL AND "status" = 'uploaded';
CREATE INDEX "evidence_files_entity_type_entity_id_seq_idx" ON "evidence_files"("entity_type", "entity_id", "seq");
CREATE INDEX "evidence_files_uploader_user_id_seq_idx" ON "evidence_files"("uploader_user_id", "seq" DESC);
CREATE INDEX "evidence_files_status_expires_at_idx" ON "evidence_files"("status", "expires_at");

CREATE TABLE "after_sales_audit_log" (
    "id" TEXT NOT NULL, "seq" SERIAL NOT NULL,
    "entity_type" TEXT NOT NULL, "entity_id" TEXT NOT NULL, "action" TEXT NOT NULL,
    "actor_user_id" TEXT NOT NULL, "actor_role" TEXT NOT NULL,
    "from_status" TEXT, "to_status" TEXT, "reason" TEXT,
    "idempotency_key" TEXT, "metadata" JSONB NOT NULL DEFAULT '{}',
    "at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "after_sales_audit_log_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "after_sales_audit_log_entity_valid" CHECK ("entity_type" IN
      ('review', 'review_report', 'dispute', 'return', 'refund', 'policy', 'evidence'))
);
CREATE UNIQUE INDEX "after_sales_audit_log_seq_key" ON "after_sales_audit_log"("seq");
CREATE UNIQUE INDEX "after_sales_audit_log_idempotency_key_key" ON "after_sales_audit_log"("idempotency_key");
CREATE INDEX "after_sales_audit_log_entity_type_entity_id_seq_idx"
  ON "after_sales_audit_log"("entity_type", "entity_id", "seq");
CREATE INDEX "after_sales_audit_log_action_at_idx" ON "after_sales_audit_log"("action", "at");

-- مفاتيح أجنبية
ALTER TABLE "product_reviews" ADD CONSTRAINT "product_reviews_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "product_reviews" ADD CONSTRAINT "product_reviews_product_id_fkey" FOREIGN KEY ("product_id") REFERENCES "products"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "product_reviews" ADD CONSTRAINT "product_reviews_seller_id_fkey" FOREIGN KEY ("seller_id") REFERENCES "sellers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "product_reviews" ADD CONSTRAINT "product_reviews_order_id_fkey" FOREIGN KEY ("order_id") REFERENCES "orders"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "product_reviews" ADD CONSTRAINT "product_reviews_order_item_id_fkey" FOREIGN KEY ("order_item_id") REFERENCES "order_items"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "review_reports" ADD CONSTRAINT "review_reports_review_id_fkey" FOREIGN KEY ("review_id") REFERENCES "product_reviews"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "review_reports" ADD CONSTRAINT "review_reports_reporter_user_id_fkey" FOREIGN KEY ("reporter_user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "disputes" ADD CONSTRAINT "disputes_order_id_fkey" FOREIGN KEY ("order_id") REFERENCES "orders"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "disputes" ADD CONSTRAINT "disputes_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "disputes" ADD CONSTRAINT "disputes_seller_id_fkey" FOREIGN KEY ("seller_id") REFERENCES "sellers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "disputes" ADD CONSTRAINT "disputes_payable_id_fkey" FOREIGN KEY ("payable_id") REFERENCES "seller_payables"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "dispute_messages" ADD CONSTRAINT "dispute_messages_dispute_id_fkey" FOREIGN KEY ("dispute_id") REFERENCES "disputes"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "dispute_messages" ADD CONSTRAINT "dispute_messages_author_user_id_fkey" FOREIGN KEY ("author_user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "return_requests" ADD CONSTRAINT "return_requests_order_id_fkey" FOREIGN KEY ("order_id") REFERENCES "orders"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "return_requests" ADD CONSTRAINT "return_requests_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "return_requests" ADD CONSTRAINT "return_requests_seller_id_fkey" FOREIGN KEY ("seller_id") REFERENCES "sellers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "return_items" ADD CONSTRAINT "return_items_return_id_fkey" FOREIGN KEY ("return_id") REFERENCES "return_requests"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "return_items" ADD CONSTRAINT "return_items_order_item_id_fkey" FOREIGN KEY ("order_item_id") REFERENCES "order_items"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "return_items" ADD CONSTRAINT "return_items_product_id_fkey" FOREIGN KEY ("product_id") REFERENCES "products"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "return_items" ADD CONSTRAINT "return_items_variant_id_fkey" FOREIGN KEY ("variant_id") REFERENCES "product_variants"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "refunds" ADD CONSTRAINT "refunds_order_id_fkey" FOREIGN KEY ("order_id") REFERENCES "orders"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "refunds" ADD CONSTRAINT "refunds_customer_id_fkey" FOREIGN KEY ("customer_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "refunds" ADD CONSTRAINT "refunds_seller_id_fkey" FOREIGN KEY ("seller_id") REFERENCES "sellers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "refunds" ADD CONSTRAINT "refunds_payable_id_fkey" FOREIGN KEY ("payable_id") REFERENCES "seller_payables"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "refunds" ADD CONSTRAINT "refunds_return_id_fkey" FOREIGN KEY ("return_id") REFERENCES "return_requests"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "refunds" ADD CONSTRAINT "refunds_dispute_id_fkey" FOREIGN KEY ("dispute_id") REFERENCES "disputes"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "refunds" ADD CONSTRAINT "refunds_payment_id_fkey" FOREIGN KEY ("payment_id") REFERENCES "order_payments"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "evidence_files" ADD CONSTRAINT "evidence_files_uploader_user_id_fkey" FOREIGN KEY ("uploader_user_id") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- الدفتر: ربط بالإرجاع/المنازعة/الاسترداد ونوع رد نقدي COD منفذ.
ALTER TABLE "financial_ledger_entries" ADD COLUMN "return_id" TEXT;
ALTER TABLE "financial_ledger_entries" ADD COLUMN "dispute_id" TEXT;
ALTER TABLE "financial_ledger_entries" ADD COLUMN "refund_id" TEXT;
ALTER TABLE "financial_ledger_entries" ADD CONSTRAINT "financial_ledger_entries_return_id_fkey"
  FOREIGN KEY ("return_id") REFERENCES "return_requests"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "financial_ledger_entries" ADD CONSTRAINT "financial_ledger_entries_dispute_id_fkey"
  FOREIGN KEY ("dispute_id") REFERENCES "disputes"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "financial_ledger_entries" ADD CONSTRAINT "financial_ledger_entries_refund_id_fkey"
  FOREIGN KEY ("refund_id") REFERENCES "refunds"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
CREATE INDEX "financial_ledger_entries_refund_id_seq_idx" ON "financial_ledger_entries"("refund_id", "seq");
CREATE INDEX "financial_ledger_entries_return_id_seq_idx" ON "financial_ledger_entries"("return_id", "seq");
CREATE INDEX "financial_ledger_entries_dispute_id_seq_idx" ON "financial_ledger_entries"("dispute_id", "seq");
ALTER TABLE "financial_ledger_entries" DROP CONSTRAINT "financial_ledger_entry_type_valid";
ALTER TABLE "financial_ledger_entries" ADD CONSTRAINT "financial_ledger_entry_type_valid"
  CHECK ("entry_type" IN ('cod_collection', 'cod_settlement',
    'seller_gross_sale', 'platform_commission', 'seller_net_payable',
    'customer_refund_due', 'reversal',
    'manual_transfer_received', 'manual_transfer_refund_paid',
    'customer_refund_paid',
    'seller_payout_paid', 'seller_debit_due', 'seller_debit_repaid'));
ALTER TABLE "financial_ledger_entries" DROP CONSTRAINT "financial_ledger_amount_shape";
ALTER TABLE "financial_ledger_entries" ADD CONSTRAINT "financial_ledger_amount_shape"
  CHECK (
    ("entry_type" IN ('cod_collection', 'seller_gross_sale',
        'seller_net_payable', 'customer_refund_due',
        'manual_transfer_received', 'seller_debit_due')
      AND "amount_yer" > 0 AND "reversal_of_id" IS NULL)
    OR ("entry_type" = 'platform_commission' AND "amount_yer" >= 0
      AND "reversal_of_id" IS NULL)
    OR ("entry_type" = 'cod_settlement' AND "amount_yer" < 0
      AND "reversal_of_id" IS NULL)
    OR ("entry_type" IN ('manual_transfer_refund_paid', 'customer_refund_paid',
        'seller_payout_paid', 'seller_debit_repaid')
      AND "amount_yer" < 0 AND "reversal_of_id" IS NOT NULL)
    OR ("entry_type" = 'reversal' AND "amount_yer" <> 0
      AND "reversal_of_id" IS NOT NULL)
  );
ALTER TABLE "financial_ledger_entries" DROP CONSTRAINT "financial_ledger_source_shape";
ALTER TABLE "financial_ledger_entries" ADD CONSTRAINT "financial_ledger_source_shape"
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
    AND ("entry_type" NOT IN ('seller_payout_paid', 'seller_debit_due',
        'seller_debit_repaid')
      OR ("seller_id" IS NOT NULL AND "seller_payable_id" IS NOT NULL
        AND "order_id" IS NOT NULL))
    AND ("entry_type" <> 'seller_payout_paid'
      OR "seller_settlement_id" IS NOT NULL)
  );

-- مخزون الإرجاع الصالح حركة موثقة من نوع جديد موجب فقط.
ALTER TABLE "stock_movements" DROP CONSTRAINT "stock_movements_type_valid";
ALTER TABLE "stock_movements" ADD CONSTRAINT "stock_movements_type_valid"
  CHECK ("type" IN ('reserve', 'release', 'adjust', 'return_restock'));
ALTER TABLE "stock_movements" DROP CONSTRAINT "stock_movements_delta_sign";
ALTER TABLE "stock_movements" ADD CONSTRAINT "stock_movements_delta_sign"
  CHECK (("type" = 'reserve' AND "quantity_delta" < 0)
    OR ("type" IN ('release', 'return_restock') AND "quantity_delta" > 0)
    OR ("type" = 'adjust' AND "quantity_delta" <> 0));

-- استردادات جزئية متعددة تعكس الأصل نفسه بحصص؛ السقف التراكمي
-- مفروض في الكود داخل معاملة مقفلة، ومفاتيح Idempotency فريدة لكل استرداد.
DROP INDEX IF EXISTS "financial_ledger_one_reversal_per_original_key";
CREATE INDEX IF NOT EXISTS "financial_ledger_reversal_of_idx"
  ON "financial_ledger_entries" ("reversal_of_id");

CREATE OR REPLACE FUNCTION "financial_ledger_reversal_cap"() RETURNS trigger AS $$
DECLARE
  original_amount integer;
  reversed_so_far integer;
BEGIN
  IF NEW."entry_type" <> 'reversal' OR NEW."reversal_of_id" IS NULL THEN
    RETURN NEW;
  END IF;
  SELECT abs("amount_yer") INTO original_amount
    FROM "financial_ledger_entries" WHERE "id" = NEW."reversal_of_id" FOR UPDATE;
  IF original_amount IS NULL THEN
    RAISE EXCEPTION 'reversal original entry missing';
  END IF;
  SELECT COALESCE(sum(abs("amount_yer")), 0) INTO reversed_so_far
    FROM "financial_ledger_entries"
    WHERE "entry_type" = 'reversal' AND "reversal_of_id" = NEW."reversal_of_id";
  IF reversed_so_far + abs(NEW."amount_yer") > original_amount THEN
    RAISE EXCEPTION 'cumulative reversals exceed original ledger entry';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
DROP TRIGGER IF EXISTS "financial_ledger_reversal_cap_trigger" ON "financial_ledger_entries";
CREATE TRIGGER "financial_ledger_reversal_cap_trigger"
  BEFORE INSERT ON "financial_ledger_entries"
  FOR EACH ROW EXECUTE FUNCTION "financial_ledger_reversal_cap"();
