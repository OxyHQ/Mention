-- oxy:deploy-phase=pre
-- The two account-erasure steps that still scanned a whole table.
--
-- posts.contentRoomHost clears the live-room host an account was on other
-- people's posts:
--   update posts set content_room_host = $1, updated_at = $2
--   where content_room_host = $3 and (oxy_user_id is null or oxy_user_id <> $4)
-- No index led with content_room_host, so every run was a sequential scan of all
-- 14M posts (10 GB) and was cancelled by the 15 s statement timeout: on
-- production (PlanetScale, 2026-11-30) one erasure failed at this step 82 times
-- in 8 hours, ~26 s of shared-primary scan each, and never finished. It is the
-- step after posts.writtenByOxyUserId, which 0144's index fixed the same way.
-- Partial: every row but a live room's is NULL (pg_stats null_frac 1.0).
--
-- eraseRecentRepliers pages post_recent_repliers by oxy_user_id; the only index
-- leads with post_id, so each page was a sequential scan of 2.6M rows, ~10 s.
--
-- Both tables are hot, so these were built CONCURRENTLY out of band first, under
-- the same names and definitions, and these statements pass over them:
--
--   CREATE INDEX CONCURRENTLY IF NOT EXISTS "posts_content_room_host_idx" ON "posts" USING btree ("content_room_host") WHERE "posts"."content_room_host" is not null;
--   CREATE INDEX CONCURRENTLY IF NOT EXISTS "post_recent_repliers_oxy_user_id_idx" ON "post_recent_repliers" USING btree ("oxy_user_id");
--
-- A failed CONCURRENTLY build leaves an INVALID index that IF NOT EXISTS would
-- skip; the guard below refuses it. DROP INDEX CONCURRENTLY it and build it
-- again before deploying.
CREATE INDEX IF NOT EXISTS "post_recent_repliers_oxy_user_id_idx" ON "post_recent_repliers" USING btree ("oxy_user_id");--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "posts_content_room_host_idx" ON "posts" USING btree ("content_room_host") WHERE "posts"."content_room_host" is not null;--> statement-breakpoint
DO $$
DECLARE
  invalid text;
BEGIN
  SELECT string_agg(c.relname, ', ') INTO invalid
  FROM pg_index i
  JOIN pg_class c ON c.oid = i.indexrelid
  JOIN pg_namespace n ON n.oid = c.relnamespace
  WHERE n.nspname = current_schema()
    AND c.relname IN ('posts_content_room_host_idx', 'post_recent_repliers_oxy_user_id_idx')
    AND NOT i.indisvalid;
  IF invalid IS NOT NULL THEN
    RAISE EXCEPTION '% not valid. A CREATE INDEX CONCURRENTLY failed part-way; DROP INDEX CONCURRENTLY it and build it again before deploying.', invalid;
  END IF;
END $$;
