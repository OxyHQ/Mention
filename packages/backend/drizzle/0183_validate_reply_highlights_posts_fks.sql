-- oxy:deploy-phase=pre
-- Validates 0182's foreign keys. SHARE UPDATE EXCLUSIVE: reads and writes keep going, and both
-- tables are new, so there is nothing to scan.
ALTER TABLE "post_reply_pins" VALIDATE CONSTRAINT "post_reply_pins_post_id_posts_id_fk";--> statement-breakpoint
ALTER TABLE "post_reply_pins" VALIDATE CONSTRAINT "post_reply_pins_reply_id_posts_id_fk";--> statement-breakpoint
ALTER TABLE "post_creator_hearts" VALIDATE CONSTRAINT "post_creator_hearts_reply_id_posts_id_fk";--> statement-breakpoint
ALTER TABLE "post_creator_hearts" VALIDATE CONSTRAINT "post_creator_hearts_post_id_posts_id_fk";
