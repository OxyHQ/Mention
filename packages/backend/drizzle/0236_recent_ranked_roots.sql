-- oxy:deploy-phase=pre
-- Recent positive roots for localized popularity scans. A language with
-- few posts can search the time range before sorting the eligible scores.
-- Prebuild on a large database and check indisvalid before deploying:
-- CREATE INDEX CONCURRENTLY IF NOT EXISTS "post_engagement_ranks_recent_roots_idx" ON "post_engagement_ranks" USING btree ("created_at" DESC NULLS LAST,"engagement_rank" DESC NULLS LAST,"post_id" DESC NULLS LAST,"languages") WHERE "post_engagement_ranks"."is_reply" = false and "post_engagement_ranks"."engagement_rank" > 0;
DO $$
BEGIN
  IF to_regclass('post_engagement_ranks_recent_roots_idx') IS NULL
     AND (SELECT reltuples FROM pg_class WHERE oid = to_regclass('post_engagement_ranks')) > 100000 THEN
    RAISE EXCEPTION 'post_engagement_ranks_recent_roots_idx must be built CONCURRENTLY out of band before this migration runs: post_engagement_ranks is too large to index inside a transaction. See packages/backend/src/db/prebuiltIndexGuard.ts.';
  END IF;
END $$;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "post_engagement_ranks_recent_roots_idx" ON "post_engagement_ranks" USING btree ("created_at" DESC NULLS LAST,"engagement_rank" DESC NULLS LAST,"post_id" DESC NULLS LAST,"languages") WHERE "post_engagement_ranks"."is_reply" = false and "post_engagement_ranks"."engagement_rank" > 0;--> statement-breakpoint
DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM pg_index i
    JOIN pg_class c ON c.oid = i.indexrelid
    JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = current_schema()
      AND c.relname = 'post_engagement_ranks_recent_roots_idx'
      AND NOT i.indisvalid
  ) THEN
    RAISE EXCEPTION 'post_engagement_ranks_recent_roots_idx is not valid. A CREATE INDEX CONCURRENTLY failed part-way; DROP INDEX CONCURRENTLY it and build it again before deploying.';
  END IF;
END $$;
