-- oxy:deploy-phase=pre
-- The three foreign keys from the watch tables (0178) to `posts`, in a migration of their own so
-- that waiting for `posts` never rolls back or redoes the tables.
--
-- LOCKS. Each takes SHARE ROW EXCLUSIVE on `posts` until commit: reads continue, writes to `posts`
-- wait. All are added NOT VALID (validated in `0180_validate_watch_posts_fks`), so nothing is
-- scanned and it is held for the commit alone. This file waits one second, not the migrator's
-- three, before it gives up and is retried, the same as `0161_quality_store_fks`.
SET LOCAL lock_timeout = '1s';
--> statement-breakpoint
ALTER TABLE "watch_history" ADD CONSTRAINT "watch_history_post_id_posts_id_fk" FOREIGN KEY ("post_id") REFERENCES "public"."posts"("id") ON DELETE cascade ON UPDATE no action NOT VALID;
--> statement-breakpoint
ALTER TABLE "playlist_items" ADD CONSTRAINT "playlist_items_post_id_posts_id_fk" FOREIGN KEY ("post_id") REFERENCES "public"."posts"("id") ON DELETE cascade ON UPDATE no action NOT VALID;
--> statement-breakpoint
ALTER TABLE "playlists" ADD CONSTRAINT "playlists_cover_post_id_posts_id_fk" FOREIGN KEY ("cover_post_id") REFERENCES "public"."posts"("id") ON DELETE set null ON UPDATE no action NOT VALID;
