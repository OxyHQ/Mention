-- oxy:deploy-phase=pre
-- Validates the two CHECKs 0176 re-added NOT VALID, and nothing else: SHARE UPDATE EXCLUSIVE, so
-- reads and writes keep going while `notifications` is scanned. Every existing row satisfies both:
-- each widened list is a superset of the one it replaced.
-- oxy:statement-timeout=900s
ALTER TABLE "notifications" VALIDATE CONSTRAINT "notifications_type_check";--> statement-breakpoint
ALTER TABLE "notifications" VALIDATE CONSTRAINT "notifications_entity_type_check";
