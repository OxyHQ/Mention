-- oxy:deploy-phase=pre
-- The video lane's index: the rank order over `has_video` rows only (0155).
--
-- `post_engagement_ranks` holds about 4.3M rows on production, so this index is
-- built CONCURRENTLY out of band BEFORE this migration runs, and the migration
-- only records it (`IF NOT EXISTS` is then a no-op):
--
--   CREATE INDEX CONCURRENTLY IF NOT EXISTS "post_engagement_ranks_video_rank_idx"
--     ON "post_engagement_ranks" USING btree ("engagement_rank" DESC NULLS LAST,
--     "created_at" DESC NULLS LAST, "post_id" DESC NULLS LAST, "is_reply", "languages")
--     WHERE "has_video";
--
-- The guard (#2244) refuses to build it in place on a large table: drizzle runs
-- each migration in a transaction, so a plain CREATE INDEX would hold SHARE on the
-- table, and block every like's trigger write, for the whole build. On dev, CI and
-- tests the table is small and the index is built here.
DO $$
BEGIN
  IF to_regclass('post_engagement_ranks_video_rank_idx') IS NULL
     AND (SELECT reltuples FROM pg_class WHERE oid = to_regclass('post_engagement_ranks')) > 100000 THEN
    RAISE EXCEPTION 'post_engagement_ranks_video_rank_idx must be built CONCURRENTLY out of band before this migration runs: see the header of 0157_post_engagement_ranks_video_index.sql';
  END IF;
END $$;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "post_engagement_ranks_video_rank_idx" ON "post_engagement_ranks" USING btree ("engagement_rank" DESC NULLS LAST,"created_at" DESC NULLS LAST,"post_id" DESC NULLS LAST,"is_reply","languages") WHERE "post_engagement_ranks"."has_video";
