-- الدفعة 131: تعليم كل محادثات الدعم غير مقروءة
-- لنطاق صاحبها. فهرس مركب لعلامات قراءة صاحب
-- حساب بمحادثاته؛ التدقيق فعل جديد في سجل
-- تدقيق الدعم القائم بلا قيد أفعال.
CREATE INDEX "support_read_markers_user_conv_idx"
    ON "support_read_markers" ("user_id", "conversation_id");
