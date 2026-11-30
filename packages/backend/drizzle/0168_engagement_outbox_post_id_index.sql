-- oxy:deploy-phase=pre
-- engagement_outbox.payload_post_id cascades from posts and had no index, so
-- every deleted post read the whole table once, and so did each retention batch
-- and each deletion preflight: 442 blocks a post at 20 000 rows, 22 213 at 1 M.
--
-- Build it CONCURRENTLY out of band first, under the same name and definition, so
-- this statement passes over it and writes to the outbox never wait:
--
--   CREATE INDEX CONCURRENTLY IF NOT EXISTS "engagement_outbox_post_id_idx" ON "engagement_outbox" USING btree ("payload_post_id");
--
-- On an outbox of more than 100 000 rows the first guard below stops the deploy
-- before any lock when that was not done (src/db/prebuiltIndexGuard.ts). A failed
-- CONCURRENTLY build leaves an INVALID index that IF NOT EXISTS would skip; the
-- last guard refuses it. DROP INDEX CONCURRENTLY it and build it again.
DO $$
BEGIN
  IF to_regclass('engagement_outbox_post_id_idx') IS NULL
     AND (SELECT reltuples FROM pg_class WHERE oid = to_regclass('engagement_outbox')) > 100000 THEN
    RAISE EXCEPTION 'engagement_outbox_post_id_idx must be built CONCURRENTLY out of band before this migration runs: engagement_outbox is too large to index inside a transaction. See packages/backend/src/db/prebuiltIndexGuard.ts.';
  END IF;
END $$;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "engagement_outbox_post_id_idx" ON "engagement_outbox" USING btree ("payload_post_id");--> statement-breakpoint
DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM pg_index i
    JOIN pg_class c ON c.oid = i.indexrelid
    JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = current_schema()
      AND c.relname = 'engagement_outbox_post_id_idx'
      AND NOT i.indisvalid
  ) THEN
    RAISE EXCEPTION 'engagement_outbox_post_id_idx is not valid. A CREATE INDEX CONCURRENTLY failed part-way; DROP INDEX CONCURRENTLY it and build it again before deploying.';
  END IF;
END $$;
