-- oxy:deploy-phase=pre
-- Validates the kind CHECK 0216 re-added NOT VALID, and nothing else: SHARE UPDATE EXCLUSIVE, so the
-- like path keeps enqueueing while `engagement_outbox` is scanned. Every remaining row satisfies it:
-- 0216 deleted the two retired kinds.
-- oxy:statement-timeout=900s
ALTER TABLE "engagement_outbox" VALIDATE CONSTRAINT "engagement_outbox_kind_check";
