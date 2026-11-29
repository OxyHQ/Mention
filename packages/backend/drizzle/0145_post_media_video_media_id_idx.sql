-- oxy:deploy-phase=pre
-- The hourly video metadata repair (scripts/lib/reconcileVideoMetadata.ts,
-- runbook 62) pages the video files posts use, in media_id order:
--   select distinct media_id from post_media where type = 'video' and ...
--   and media_id > $1 order by media_id limit 100
-- Through post_media_media_id_idx each page also walked every image row in
-- between (videos are ~446k of 3.69M rows): on production (PlanetScale,
-- 2026-11-29) 1,339 blocks and 54 ms a page, ~1,900 pages an hour, ~2.5M block
-- reads an hour in the shared buffer cache. Through this partial index it is
-- an index-only scan: 88 blocks, 0.84 ms. Its cadence and results are unchanged.
--
-- post_media is a hot table, so this was built CONCURRENTLY out of band first
-- (2026-11-29 16:09 UTC, 20 s, 58 MB, valid), under the same name and
-- definition, and this statement passes over it:
--
--   CREATE INDEX CONCURRENTLY IF NOT EXISTS "post_media_video_media_id_idx" ON "post_media" USING btree ("media_id") WHERE "post_media"."type" = 'video';
--
-- A failed CONCURRENTLY build leaves an INVALID index that IF NOT EXISTS would
-- skip; the guard below refuses it. DROP INDEX CONCURRENTLY it and build it
-- again before deploying.
CREATE INDEX IF NOT EXISTS "post_media_video_media_id_idx" ON "post_media" USING btree ("media_id") WHERE "post_media"."type" = 'video';--> statement-breakpoint
DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM pg_index i
    JOIN pg_class c ON c.oid = i.indexrelid
    JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = current_schema()
      AND c.relname = 'post_media_video_media_id_idx'
      AND NOT i.indisvalid
  ) THEN
    RAISE EXCEPTION 'post_media_video_media_id_idx is not valid. A CREATE INDEX CONCURRENTLY failed part-way; DROP INDEX CONCURRENTLY it and build it again before deploying.';
  END IF;
END $$;
