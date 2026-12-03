-- oxy:deploy-phase=pre
-- The video lane's index: the rank order over `has_video` rows only (0163).
--
-- `post_engagement_ranks` holds about 4.5M rows on production, so this index is
-- built CONCURRENTLY out of band BEFORE this migration runs, under the same name
-- and definition, and the migration only records it (`IF NOT EXISTS` is then a
-- no-op):
--
--   CREATE INDEX CONCURRENTLY IF NOT EXISTS "post_engagement_ranks_video_rank_idx"
--     ON "post_engagement_ranks" USING btree ("engagement_rank" DESC NULLS LAST,
--     "created_at" DESC NULLS LAST, "post_id" DESC NULLS LAST, "is_reply", "languages")
--     WHERE "has_video";
--
-- A failed CONCURRENTLY build leaves an INVALID index that IF NOT EXISTS would
-- skip; the last guard below refuses it. DROP INDEX CONCURRENTLY it and build it
-- again before deploying.
-- The prebuilt-index guard below (packages/backend/src/db/prebuiltIndexGuard.ts)
-- stops the deploy before any lock when the index was not built out of band
-- first: drizzle runs each migration in a transaction, so a plain CREATE INDEX
-- would hold SHARE on the table, and block every like's trigger write, for the
-- whole build. On dev, CI and tests the table is small and the index is built here.
DO $$
BEGIN
  IF to_regclass('post_engagement_ranks_video_rank_idx') IS NULL
     AND (SELECT reltuples FROM pg_class WHERE oid = to_regclass('post_engagement_ranks')) > 100000 THEN
    RAISE EXCEPTION 'post_engagement_ranks_video_rank_idx must be built CONCURRENTLY out of band before this migration runs: post_engagement_ranks is too large to index inside a transaction. See packages/backend/src/db/prebuiltIndexGuard.ts.';
  END IF;
END $$;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "post_engagement_ranks_video_rank_idx" ON "post_engagement_ranks" USING btree ("engagement_rank" DESC NULLS LAST,"created_at" DESC NULLS LAST,"post_id" DESC NULLS LAST,"is_reply","languages") WHERE "post_engagement_ranks"."has_video";--> statement-breakpoint
DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM pg_index i
    JOIN pg_class c ON c.oid = i.indexrelid
    JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = current_schema()
      AND c.relname = 'post_engagement_ranks_video_rank_idx'
      AND NOT i.indisvalid
  ) THEN
    RAISE EXCEPTION 'post_engagement_ranks_video_rank_idx is not valid. A CREATE INDEX CONCURRENTLY failed part-way; DROP INDEX CONCURRENTLY it and build it again before deploying.';
  END IF;
END $$;
