-- oxy:deploy-phase=pre
-- Validates what 0229 and 0230 added NOT VALID, and nothing else: SHARE UPDATE EXCLUSIVE, so reads and
-- writes keep going while the tables are scanned. Every existing row satisfies them: the widened
-- lists are supersets, and no row names a statement yet.
-- oxy:statement-timeout=900s
ALTER TABLE "notifications" VALIDATE CONSTRAINT "notifications_type_check";--> statement-breakpoint
ALTER TABLE "notifications" VALIDATE CONSTRAINT "notifications_entity_type_check";--> statement-breakpoint
ALTER TABLE "moderation_outbox" VALIDATE CONSTRAINT "moderation_outbox_payload_statement_id_moderation_statements_id_fk";
