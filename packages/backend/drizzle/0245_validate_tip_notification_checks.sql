-- oxy:deploy-phase=pre
-- Validates what 0244 added NOT VALID, and nothing else: SHARE UPDATE EXCLUSIVE, so reads and writes keep
-- going while the table is scanned. Every existing row satisfies them: the widened lists are supersets, and
-- no row names a tip yet.
-- oxy:statement-timeout=900s
ALTER TABLE "notifications" VALIDATE CONSTRAINT "notifications_type_check";--> statement-breakpoint
ALTER TABLE "notifications" VALIDATE CONSTRAINT "notifications_entity_type_check";
