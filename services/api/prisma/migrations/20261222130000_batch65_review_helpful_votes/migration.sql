-- الدفعة 65: تصويت «مفيد» لمراجعات موثقة منشورة.
-- صوت واحد لكل عميل/مراجعة بقيد فريد؛ العدّاد العام مجمل
-- فقط ولا قائمة مصوّتين لأي دور في API (الهوية في تدقيق
-- الإدارة الموحد وحده كأفعال ما بعد البيع القائمة).
-- لا Seed بأصوات، ولا أثر على التقييم أو الترتيب المدفوع.
CREATE TABLE "review_helpful_votes" (
    "seq" SERIAL NOT NULL,
    "review_id" TEXT NOT NULL,
    "customer_id" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ(6) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "review_helpful_votes_pkey" PRIMARY KEY ("seq")
);
CREATE UNIQUE INDEX "review_helpful_votes_seq_key"
    ON "review_helpful_votes"("seq");
CREATE UNIQUE INDEX "review_helpful_votes_review_customer_key"
    ON "review_helpful_votes"("review_id", "customer_id");
CREATE INDEX "review_helpful_votes_review_idx"
    ON "review_helpful_votes"("review_id");
CREATE INDEX "review_helpful_votes_customer_idx"
    ON "review_helpful_votes"("customer_id");
ALTER TABLE "review_helpful_votes"
    ADD CONSTRAINT "review_helpful_votes_review_id_fkey"
    FOREIGN KEY ("review_id") REFERENCES "product_reviews"("id")
    ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "review_helpful_votes"
    ADD CONSTRAINT "review_helpful_votes_customer_id_fkey"
    FOREIGN KEY ("customer_id") REFERENCES "users"("id")
    ON DELETE CASCADE ON UPDATE CASCADE;
