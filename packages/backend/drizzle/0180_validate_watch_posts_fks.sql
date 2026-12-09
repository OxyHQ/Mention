-- oxy:deploy-phase=pre
-- Validates 0179's foreign keys. SHARE UPDATE EXCLUSIVE: reads and writes keep going, and the
-- three tables are new, so there is nothing to scan.
ALTER TABLE "watch_history" VALIDATE CONSTRAINT "watch_history_post_id_posts_id_fk";--> statement-breakpoint
ALTER TABLE "playlist_items" VALIDATE CONSTRAINT "playlist_items_post_id_posts_id_fk";--> statement-breakpoint
ALTER TABLE "playlists" VALIDATE CONSTRAINT "playlists_cover_post_id_posts_id_fk";
