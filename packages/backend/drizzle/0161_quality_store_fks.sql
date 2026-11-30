-- oxy:deploy-phase=pre
-- The two foreign keys from the quality store to `posts`, in a migration of
-- their own so that waiting for `posts` never rolls back or redoes the tables.
--
-- LOCKS. Each takes SHARE ROW EXCLUSIVE on `posts` until commit: reads continue,
-- writes to `posts` wait. Both are added NOT VALID (validated in
-- `0162_validate_quality_store_fks`), so nothing is scanned and it is held for
-- the commit alone. The risk is waiting for it: behind
-- a long transaction on `posts` every later write queues, so this file waits one
-- second, not the migrator's three, before it gives up and is retried. An
-- ordinary autovacuum of `posts` in the way is cancelled by Postgres; an
-- anti-wraparound vacuum, a CREATE INDEX CONCURRENTLY or a long backfill
-- transaction is not, and would exhaust the retries. Deploy with none running.
SET LOCAL lock_timeout = '1s';
--> statement-breakpoint
ALTER TABLE "post_quality" ADD CONSTRAINT "post_quality_post_id_posts_id_fk" FOREIGN KEY ("post_id") REFERENCES "public"."posts"("id") ON DELETE cascade ON UPDATE no action NOT VALID;
--> statement-breakpoint
ALTER TABLE "quality_signals" ADD CONSTRAINT "quality_signals_post_id_posts_id_fk" FOREIGN KEY ("post_id") REFERENCES "public"."posts"("id") ON DELETE cascade ON UPDATE no action NOT VALID;
