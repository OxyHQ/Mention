-- oxy:deploy-phase=pre
-- Validates the CHECK 0188 re-added NOT VALID, and nothing else: SHARE UPDATE EXCLUSIVE, so reads
-- and writes keep going while `notifications` is scanned. Every existing row satisfies it: the
-- widened list is a superset of the one it replaced.
-- oxy:statement-timeout=900s
ALTER TABLE "notifications" VALIDATE CONSTRAINT "notifications_type_check";
