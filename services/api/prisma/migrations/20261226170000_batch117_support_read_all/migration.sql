-- الدفعة 117: تعليم كل محادثات الدعم مقروءة.
-- فهرس جزئي للرسائل الظاهرة بنطاق المحادثة
-- والتسلسل لحساب غير المقروء دفعة واحدة.
CREATE INDEX "support_messages_visible_conv_seq_idx"
    ON "support_messages" ("conversation_id", "seq")
    WHERE "kind" = 'message' AND "hidden_at" IS NULL;
