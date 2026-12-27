-- الدفعة 10: رفع صور منتجات حقيقي — توسعة product_images وتدقيقها.
ALTER TABLE "product_images" ALTER COLUMN "product_id" DROP NOT NULL;
ALTER TABLE "product_images"
  ADD COLUMN "seller_id" TEXT,
  ADD COLUMN "status" TEXT NOT NULL DEFAULT 'ready',
  ADD COLUMN "mime_type" TEXT,
  ADD COLUMN "size_bytes" INTEGER,
  ADD COLUMN "width" INTEGER,
  ADD COLUMN "height" INTEGER,
  ADD COLUMN "sha256" TEXT,
  ADD COLUMN "thumb_key" TEXT,
  ADD COLUMN "medium_key" TEXT,
  ADD COLUMN "large_key" TEXT,
  ADD COLUMN "expires_at" TIMESTAMPTZ(6),
  ADD COLUMN "deleted_at" TIMESTAMPTZ(6),
  ADD COLUMN "file_deleted_at" TIMESTAMPTZ(6),
  ADD COLUMN "delete_attempts" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN "last_delete_error" TEXT;
-- مالك الصور القديمة من منتجها.
UPDATE "product_images" pi SET "seller_id" = p."seller_id"
  FROM "products" p WHERE p."id" = pi."product_id";
ALTER TABLE "product_images" DROP CONSTRAINT "product_images_product_id_fkey";
ALTER TABLE "product_images" ADD CONSTRAINT "product_images_product_id_fkey"
  FOREIGN KEY ("product_id") REFERENCES "products"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "product_images" ADD CONSTRAINT "product_images_seller_id_fkey"
  FOREIGN KEY ("seller_id") REFERENCES "sellers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
-- ترتيب فريد للجاهزة المرتبطة فقط؛ المحذوفة/المعلقة لا تحجز موضعاً.
DROP INDEX "product_images_product_id_sort_order_key";
CREATE UNIQUE INDEX "product_images_ready_sort_key"
  ON "product_images"("product_id", "sort_order")
  WHERE "product_id" IS NOT NULL AND "status" = 'ready';
-- فرادة المفتاح للمرفوعة الحقيقية فقط؛ المفاتيح القديمة الموسومة قد تتكرر.
CREATE UNIQUE INDEX "product_images_uploaded_storage_key_key"
  ON "product_images"("storage_key") WHERE "storage_key" IS NOT NULL AND "mime_type" IS NOT NULL;
CREATE INDEX "product_images_product_id_status_sort_order_idx"
  ON "product_images"("product_id", "status", "sort_order");
CREATE INDEX "product_images_seller_id_status_created_at_idx"
  ON "product_images"("seller_id", "status", "created_at");
CREATE INDEX "product_images_status_expires_at_idx"
  ON "product_images"("status", "expires_at");
ALTER TABLE "product_images" DROP CONSTRAINT "product_images_source_present";
ALTER TABLE "product_images"
  ADD CONSTRAINT "product_images_status_check"
    CHECK ("status" IN ('pending','ready','deleted')),
  ADD CONSTRAINT "product_images_mime_check"
    CHECK ("mime_type" IS NULL OR "mime_type" IN ('image/jpeg','image/png','image/webp')),
  ADD CONSTRAINT "product_images_size_check"
    CHECK ("size_bytes" IS NULL OR ("size_bytes" > 0 AND "size_bytes" <= 5242880)),
  ADD CONSTRAINT "product_images_dims_check"
    CHECK (("width" IS NULL AND "height" IS NULL) OR
           ("width" BETWEEN 1 AND 6000 AND "height" BETWEEN 1 AND 6000
            AND "width"::bigint * "height"::bigint <= 25000000)),
  ADD CONSTRAINT "product_images_sha_check"
    CHECK ("sha256" IS NULL OR "sha256" ~ '^[a-f0-9]{64}$'),
  ADD CONSTRAINT "product_images_delete_attempts_check"
    CHECK ("delete_attempts" >= 0),
  -- ready مرتبطة بمنتج دائماً؛ المرفوعة الحقيقية (mime) لها ملف ومالك وأبعاد.
  ADD CONSTRAINT "product_images_ready_check"
    CHECK ("status" <> 'ready' OR "product_id" IS NOT NULL),
  ADD CONSTRAINT "product_images_uploaded_check"
    CHECK ("mime_type" IS NULL OR ("seller_id" IS NOT NULL AND "storage_key" IS NOT NULL
           AND "size_bytes" IS NOT NULL AND "width" IS NOT NULL AND "height" IS NOT NULL
           AND "sha256" IS NOT NULL AND "url" IS NULL)),
  ADD CONSTRAINT "product_images_pending_check"
    CHECK ("status" <> 'pending' OR ("seller_id" IS NOT NULL AND "product_id" IS NULL
           AND "expires_at" IS NOT NULL)),
  ADD CONSTRAINT "product_images_deleted_check"
    CHECK (("status" = 'deleted') = ("deleted_at" IS NOT NULL)),
  ADD CONSTRAINT "product_images_source_check"
    CHECK ("status" <> 'ready' OR "url" IS NOT NULL OR "storage_key" IS NOT NULL);
CREATE TABLE "product_image_audit_log" (
    "id" TEXT NOT NULL,
    "seq" SERIAL NOT NULL,
    "image_id" TEXT NOT NULL,
    "product_id" TEXT,
    "seller_id" TEXT,
    "action" TEXT NOT NULL,
    "actor_user_id" TEXT NOT NULL,
    "actor_role" TEXT NOT NULL,
    "reason_ar" TEXT,
    "reason_en" TEXT,
    "at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "product_image_audit_log_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "product_image_audit_log_action_check"
      CHECK ("action" IN ('upload_intent','uploaded','attached','reordered','deleted','delete_failed','file_deleted','cleanup_deleted','product_deleted'))
);
CREATE UNIQUE INDEX "product_image_audit_log_seq_key" ON "product_image_audit_log"("seq");
CREATE INDEX "product_image_audit_log_image_id_at_idx" ON "product_image_audit_log"("image_id", "at");
CREATE INDEX "product_image_audit_log_product_id_at_idx" ON "product_image_audit_log"("product_id", "at");
CREATE INDEX "product_image_audit_log_seller_id_at_idx" ON "product_image_audit_log"("seller_id", "at");
ALTER TABLE "product_image_audit_log" ADD CONSTRAINT "product_image_audit_log_image_id_fkey"
  FOREIGN KEY ("image_id") REFERENCES "product_images"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
