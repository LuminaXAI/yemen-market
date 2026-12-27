-- الدفعة 22: دعم ومحادثات طلب.
-- محادثة عميل/إدارة دعم وبائع مدعو عند الحاجة بلا كشف هاتف/عنوان/
-- اسم عميل للبائع، حالات ومهل رد قابلة للضبط وتصعيد داخلي، رسائل
-- وصور أدلة خاصة موقعة وملاحظات داخلية وقوالب رد وتدقيق.
-- لا SMS/FCM ولا سياسة أو بيانات حقيقية جديدة مزروعة.

CREATE TABLE "support_policy" (
  "id" TEXT NOT NULL,
  "admin_response_hours" INTEGER NOT NULL DEFAULT 24,
  "customer_response_hours" INTEGER NOT NULL DEFAULT 48,
  "seller_response_hours" INTEGER NOT NULL DEFAULT 48,
  "reopen_window_days" INTEGER NOT NULL DEFAULT 14,
  "max_open_per_customer" INTEGER NOT NULL DEFAULT 5,
  "messages_per_minute" INTEGER NOT NULL DEFAULT 10,
  "max_attachments_per_message" INTEGER NOT NULL DEFAULT 3,
  "max_attachments_per_conversation" INTEGER NOT NULL DEFAULT 20,
  "updated_by_user_id" TEXT,
  "update_reason" TEXT,
  "version" INTEGER NOT NULL DEFAULT 0,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "support_policy_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "support_policy_hours_valid" CHECK (
    "admin_response_hours" BETWEEN 1 AND 720
    AND "customer_response_hours" BETWEEN 1 AND 720
    AND "seller_response_hours" BETWEEN 1 AND 720),
  CONSTRAINT "support_policy_limits_valid" CHECK (
    "reopen_window_days" BETWEEN 1 AND 90
    AND "max_open_per_customer" BETWEEN 1 AND 50
    AND "messages_per_minute" BETWEEN 1 AND 60
    AND "max_attachments_per_message" BETWEEN 0 AND 10
    AND "max_attachments_per_conversation" BETWEEN 0 AND 100
    AND "version" >= 0)
);

CREATE TABLE "support_conversations" (
  "id" TEXT NOT NULL,
  "seq" SERIAL NOT NULL,
  "customer_id" TEXT NOT NULL,
  "order_id" TEXT,
  "order_number" TEXT,
  "subject" TEXT NOT NULL,
  "category" TEXT NOT NULL DEFAULT 'general',
  "status" TEXT NOT NULL DEFAULT 'OPEN',
  "priority" TEXT NOT NULL DEFAULT 'normal',
  "assigned_admin_user_id" TEXT,
  "invited_seller_id" TEXT,
  "seller_invited_by_role" TEXT,
  "seller_invited_at" TIMESTAMPTZ(6),
  "awaiting_role" TEXT,
  "response_due_at" TIMESTAMPTZ(6),
  "escalated_at" TIMESTAMPTZ(6),
  "escalation_level" INTEGER NOT NULL DEFAULT 0,
  "last_message_at" TIMESTAMPTZ(6),
  "last_message_by_role" TEXT,
  "resolved_at" TIMESTAMPTZ(6),
  "resolved_by_user_id" TEXT,
  "closed_at" TIMESTAMPTZ(6),
  "closed_by_user_id" TEXT,
  "reopened_count" INTEGER NOT NULL DEFAULT 0,
  "create_idempotency_key" TEXT,
  "version" INTEGER NOT NULL DEFAULT 0,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "support_conversations_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "support_conversations_subject_shape"
    CHECK (length(btrim("subject")) BETWEEN 3 AND 160),
  CONSTRAINT "support_conversations_category_valid" CHECK ("category" IN
    ('general','order','payment','delivery','product','account','other')),
  CONSTRAINT "support_conversations_status_valid" CHECK ("status" IN
    ('OPEN','WAITING_CUSTOMER','WAITING_ADMIN','WAITING_SELLER',
     'RESOLVED','CLOSED')),
  CONSTRAINT "support_conversations_priority_valid"
    CHECK ("priority" IN ('normal','high')),
  CONSTRAINT "support_conversations_awaiting_valid" CHECK (
    "awaiting_role" IS NULL
    OR "awaiting_role" IN ('customer','admin','seller')),
  CONSTRAINT "support_conversations_counts_valid" CHECK (
    "escalation_level" >= 0 AND "reopened_count" >= 0 AND "version" >= 0),
  CONSTRAINT "support_conversations_customer_id_fkey"
    FOREIGN KEY ("customer_id") REFERENCES "users"("id")
    ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "support_conversations_order_id_fkey"
    FOREIGN KEY ("order_id") REFERENCES "orders"("id")
    ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "support_conversations_assigned_admin_user_id_fkey"
    FOREIGN KEY ("assigned_admin_user_id") REFERENCES "users"("id")
    ON DELETE SET NULL ON UPDATE CASCADE,
  CONSTRAINT "support_conversations_invited_seller_id_fkey"
    FOREIGN KEY ("invited_seller_id") REFERENCES "sellers"("id")
    ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "support_conversations_seq_key"
  ON "support_conversations"("seq");
CREATE UNIQUE INDEX "support_conversations_create_idempotency_key_key"
  ON "support_conversations"("create_idempotency_key");
CREATE INDEX "support_conversations_customer_id_seq_idx"
  ON "support_conversations"("customer_id", "seq" DESC);
CREATE INDEX "support_conversations_status_seq_idx"
  ON "support_conversations"("status", "seq" DESC);
CREATE INDEX "support_conversations_invited_seller_id_status_seq_idx"
  ON "support_conversations"("invited_seller_id", "status", "seq" DESC);
CREATE INDEX "support_conversations_order_id_seq_idx"
  ON "support_conversations"("order_id", "seq" DESC);
CREATE INDEX "support_conversations_response_due_at_idx"
  ON "support_conversations"("response_due_at");
CREATE INDEX "support_conversations_assigned_admin_user_id_status_idx"
  ON "support_conversations"("assigned_admin_user_id", "status");

CREATE TABLE "support_messages" (
  "id" TEXT NOT NULL,
  "seq" SERIAL NOT NULL,
  "conversation_id" TEXT NOT NULL,
  "author_user_id" TEXT NOT NULL,
  "author_role" TEXT NOT NULL,
  "kind" TEXT NOT NULL DEFAULT 'message',
  "body" TEXT NOT NULL,
  "template_id" TEXT,
  "template_title_ar" TEXT,
  "hidden_at" TIMESTAMPTZ(6),
  "hidden_by_user_id" TEXT,
  "hidden_reason" TEXT,
  "idempotency_key" TEXT,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "support_messages_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "support_messages_body_shape"
    CHECK (length(btrim("body")) BETWEEN 1 AND 2000),
  CONSTRAINT "support_messages_author_role_valid"
    CHECK ("author_role" IN ('customer','seller','admin','system')),
  CONSTRAINT "support_messages_kind_valid"
    CHECK ("kind" IN ('message','internal_note','system')),
  CONSTRAINT "support_messages_internal_admin_only" CHECK (
    "kind" <> 'internal_note' OR "author_role" = 'admin'),
  CONSTRAINT "support_messages_hidden_shape" CHECK (
    ("hidden_at" IS NULL AND "hidden_by_user_id" IS NULL
      AND "hidden_reason" IS NULL)
    OR ("hidden_at" IS NOT NULL AND "hidden_by_user_id" IS NOT NULL
      AND length(btrim("hidden_reason")) BETWEEN 3 AND 500)),
  CONSTRAINT "support_messages_conversation_id_fkey"
    FOREIGN KEY ("conversation_id") REFERENCES "support_conversations"("id")
    ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "support_messages_author_user_id_fkey"
    FOREIGN KEY ("author_user_id") REFERENCES "users"("id")
    ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "support_messages_seq_key" ON "support_messages"("seq");
CREATE UNIQUE INDEX "support_messages_idempotency_key_key"
  ON "support_messages"("idempotency_key");
CREATE INDEX "support_messages_conversation_id_seq_idx"
  ON "support_messages"("conversation_id", "seq");
CREATE INDEX "support_messages_author_user_id_created_at_idx"
  ON "support_messages"("author_user_id", "created_at");
-- بحث نصي في الرسائل الظاهرة (ثلاثيات؛ الامتداد من الدفعة 17).
CREATE INDEX "support_messages_body_trgm_idx"
  ON "support_messages" USING gin ("body" gin_trgm_ops);

CREATE TABLE "support_attachments" (
  "id" TEXT NOT NULL,
  "seq" SERIAL NOT NULL,
  "conversation_id" TEXT NOT NULL,
  "message_id" TEXT,
  "uploader_user_id" TEXT NOT NULL,
  "uploader_role" TEXT NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'pending_upload',
  "declared_size_bytes" INTEGER NOT NULL,
  "declared_mime_type" TEXT NOT NULL,
  "storage_key" TEXT,
  "mime_type" TEXT,
  "size_bytes" INTEGER,
  "width" INTEGER,
  "height" INTEGER,
  "original_sha256" TEXT,
  "sha256" TEXT,
  "expires_at" TIMESTAMPTZ(6) NOT NULL,
  "uploaded_at" TIMESTAMPTZ(6),
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "support_attachments_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "support_attachments_status_valid" CHECK ("status" IN
    ('pending_upload','uploaded','scan_rejected','expired')),
  CONSTRAINT "support_attachments_uploader_role_valid"
    CHECK ("uploader_role" IN ('customer','seller','admin')),
  CONSTRAINT "support_attachments_size_valid" CHECK (
    "declared_size_bytes" > 0
    AND ("size_bytes" IS NULL OR "size_bytes" > 0)),
  CONSTRAINT "support_attachments_conversation_id_fkey"
    FOREIGN KEY ("conversation_id") REFERENCES "support_conversations"("id")
    ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "support_attachments_message_id_fkey"
    FOREIGN KEY ("message_id") REFERENCES "support_messages"("id")
    ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "support_attachments_uploader_user_id_fkey"
    FOREIGN KEY ("uploader_user_id") REFERENCES "users"("id")
    ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "support_attachments_seq_key"
  ON "support_attachments"("seq");
CREATE UNIQUE INDEX "support_attachments_storage_key_key"
  ON "support_attachments"("storage_key");
CREATE INDEX "support_attachments_conversation_id_seq_idx"
  ON "support_attachments"("conversation_id", "seq");
CREATE INDEX "support_attachments_message_id_idx"
  ON "support_attachments"("message_id");
CREATE INDEX "support_attachments_uploader_user_id_seq_idx"
  ON "support_attachments"("uploader_user_id", "seq" DESC);
CREATE INDEX "support_attachments_status_expires_at_idx"
  ON "support_attachments"("status", "expires_at");

CREATE TABLE "support_read_markers" (
  "conversation_id" TEXT NOT NULL,
  "user_id" TEXT NOT NULL,
  "role" TEXT NOT NULL,
  "last_read_message_seq" INTEGER NOT NULL DEFAULT 0,
  "last_read_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "support_read_markers_pkey"
    PRIMARY KEY ("conversation_id", "user_id"),
  CONSTRAINT "support_read_markers_role_valid"
    CHECK ("role" IN ('customer','seller','admin')),
  CONSTRAINT "support_read_markers_seq_valid"
    CHECK ("last_read_message_seq" >= 0),
  CONSTRAINT "support_read_markers_conversation_id_fkey"
    FOREIGN KEY ("conversation_id") REFERENCES "support_conversations"("id")
    ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "support_read_markers_user_id_fkey"
    FOREIGN KEY ("user_id") REFERENCES "users"("id")
    ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX "support_read_markers_user_id_idx"
  ON "support_read_markers"("user_id");

CREATE TABLE "support_templates" (
  "id" TEXT NOT NULL,
  "seq" SERIAL NOT NULL,
  "title_ar" TEXT NOT NULL,
  "body_ar" TEXT NOT NULL,
  "category" TEXT,
  "is_active" BOOLEAN NOT NULL DEFAULT true,
  "is_demo" BOOLEAN NOT NULL DEFAULT false,
  "sort_order" INTEGER NOT NULL DEFAULT 0,
  "created_by_user_id" TEXT,
  "updated_by_user_id" TEXT,
  "version" INTEGER NOT NULL DEFAULT 0,
  "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "support_templates_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "support_templates_title_shape"
    CHECK (length(btrim("title_ar")) BETWEEN 2 AND 120),
  CONSTRAINT "support_templates_body_shape"
    CHECK (length(btrim("body_ar")) BETWEEN 2 AND 2000),
  CONSTRAINT "support_templates_version_valid" CHECK ("version" >= 0)
);
CREATE UNIQUE INDEX "support_templates_seq_key"
  ON "support_templates"("seq");
CREATE INDEX "support_templates_is_active_sort_order_seq_idx"
  ON "support_templates"("is_active", "sort_order", "seq");

CREATE TABLE "support_audit_log" (
  "id" TEXT NOT NULL,
  "seq" SERIAL NOT NULL,
  "entity_type" TEXT NOT NULL,
  "entity_id" TEXT NOT NULL,
  "action" TEXT NOT NULL,
  "actor_user_id" TEXT NOT NULL,
  "actor_role" TEXT NOT NULL,
  "from_status" TEXT,
  "to_status" TEXT,
  "reason" TEXT,
  "idempotency_key" TEXT,
  "metadata" JSONB NOT NULL DEFAULT '{}',
  "at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "support_audit_log_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "support_audit_log_seq_key"
  ON "support_audit_log"("seq");
CREATE UNIQUE INDEX "support_audit_log_idempotency_key_key"
  ON "support_audit_log"("idempotency_key");
CREATE INDEX "support_audit_log_entity_type_entity_id_seq_idx"
  ON "support_audit_log"("entity_type", "entity_id", "seq");
CREATE INDEX "support_audit_log_action_at_idx"
  ON "support_audit_log"("action", "at");
