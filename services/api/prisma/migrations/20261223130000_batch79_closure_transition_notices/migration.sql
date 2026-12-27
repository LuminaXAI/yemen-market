-- الدفعة 79: مطالبة إشعار بدء/انتهاء إغلاق متجر مؤقت مرة واحدة.
ALTER TABLE "seller_closures"
  ADD COLUMN "started_notified_at" TIMESTAMPTZ(6),
  ADD COLUMN "ended_notified_at" TIMESTAMPTZ(6);

-- لا أثر رجعي: إغلاقات بدأت/انتهت قبل هذه الترحيلة تُطالب صامتة
-- فلا يصل إشعار بدء/انتهاء تاريخي عند أول فحص جدولة.
UPDATE "seller_closures"
SET "started_notified_at" = "starts_at"
WHERE "starts_at" <= now();
UPDATE "seller_closures"
SET "ended_notified_at" = COALESCE("ended_at", "ends_at")
WHERE COALESCE("ended_at", "ends_at") <= now()
   OR "cancelled_at" IS NOT NULL;

CREATE INDEX "seller_closures_started_notified_at_starts_at_idx"
  ON "seller_closures" ("started_notified_at", "starts_at");
CREATE INDEX "seller_closures_ended_notified_at_ends_at_idx"
  ON "seller_closures" ("ended_notified_at", "ends_at");

ALTER TABLE "seller_closure_audit_log"
  DROP CONSTRAINT "seller_closure_audit_log_action_check";
ALTER TABLE "seller_closure_audit_log"
  ADD CONSTRAINT "seller_closure_audit_log_action_check"
  CHECK ("action" IN (
    'created', 'cancelled', 'ended_early',
    'closure_started', 'closure_ended'
  ));
