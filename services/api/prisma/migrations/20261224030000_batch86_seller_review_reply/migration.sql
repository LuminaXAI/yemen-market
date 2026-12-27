-- الدفعة 86: رد بائع واحد على مراجعة موثقة لمنتجه.
-- الرد عام مع المراجعة المنشورة وحدها؛ إخفاء المراجعة
-- يخفي الرد عن العامة والعميل، ولا حذف تاريخ.
ALTER TABLE "product_reviews"
  ADD COLUMN "seller_reply_text" TEXT,
  ADD COLUMN "seller_reply_at" TIMESTAMPTZ(6),
  ADD COLUMN "seller_reply_edited_count" INTEGER NOT NULL DEFAULT 0,
  ADD CONSTRAINT "product_reviews_seller_reply_check"
    CHECK (
      ("seller_reply_text" IS NULL AND "seller_reply_at" IS NULL)
      OR ("seller_reply_text" IS NOT NULL
        AND "seller_reply_at" IS NOT NULL
        AND char_length("seller_reply_text") BETWEEN 3 AND 1000)
    ),
  ADD CONSTRAINT "product_reviews_seller_reply_edited_check"
    CHECK ("seller_reply_edited_count" >= 0);
