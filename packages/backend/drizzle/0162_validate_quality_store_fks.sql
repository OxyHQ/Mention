-- oxy:deploy-phase=pre
-- Validate the quality store's foreign keys, added NOT VALID by
-- `0161_quality_store_fks`. VALIDATE reads the referencing table, which is new and
-- empty, and blocks neither reads nor writes of `posts`.
ALTER TABLE "post_quality" VALIDATE CONSTRAINT "post_quality_post_id_posts_id_fk";
--> statement-breakpoint
ALTER TABLE "quality_signals" VALIDATE CONSTRAINT "quality_signals_post_id_posts_id_fk";
