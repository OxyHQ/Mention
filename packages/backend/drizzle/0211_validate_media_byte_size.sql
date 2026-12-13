-- oxy:deploy-phase=pre
-- oxy:statement-timeout=600s
-- Reads and writes go on while these scan (SHARE UPDATE EXCLUSIVE).
ALTER TABLE "post_media" VALIDATE CONSTRAINT "post_media_byte_size_check";--> statement-breakpoint
ALTER TABLE "post_variant_media" VALIDATE CONSTRAINT "post_variant_media_byte_size_check";
