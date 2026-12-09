-- oxy:deploy-phase=pre
-- The four foreign keys from 0181's tables to `posts`, in a migration of their own. Each takes
-- SHARE ROW EXCLUSIVE on `posts` until commit; all are NOT VALID (validated in
-- `0183_validate_reply_highlights_posts_fks`), so nothing is scanned, and this file waits one
-- second for the lock before it is retried, the same as `0179_watch_posts_fks`.
SET LOCAL lock_timeout = '1s';
--> statement-breakpoint
ALTER TABLE "post_reply_pins" ADD CONSTRAINT "post_reply_pins_post_id_posts_id_fk" FOREIGN KEY ("post_id") REFERENCES "public"."posts"("id") ON DELETE cascade ON UPDATE no action NOT VALID;
--> statement-breakpoint
ALTER TABLE "post_reply_pins" ADD CONSTRAINT "post_reply_pins_reply_id_posts_id_fk" FOREIGN KEY ("reply_id") REFERENCES "public"."posts"("id") ON DELETE cascade ON UPDATE no action NOT VALID;
--> statement-breakpoint
ALTER TABLE "post_creator_hearts" ADD CONSTRAINT "post_creator_hearts_reply_id_posts_id_fk" FOREIGN KEY ("reply_id") REFERENCES "public"."posts"("id") ON DELETE cascade ON UPDATE no action NOT VALID;
--> statement-breakpoint
ALTER TABLE "post_creator_hearts" ADD CONSTRAINT "post_creator_hearts_post_id_posts_id_fk" FOREIGN KEY ("post_id") REFERENCES "public"."posts"("id") ON DELETE cascade ON UPDATE no action NOT VALID;
