-- oxy:deploy-phase=pre
-- Who holds a federation media-cache file (db/federation/mediaCacheHolders.ts):
-- Oxy's holders query (files.holders_query, up to 2,000 ids a request), the
-- eviction job, the worker's cleanup and the blocked-domain purge look
-- federated_media_cache rows up BY file id:
--   select oxy_file_id from federated_media_cache
--   where oxy_file_id = any($1) and state <> 'evicted' [and remote_url <> all($2)]
--   (and the same on poster_file_id)
-- No index led with either column, so every lookup was a sequential scan of the
-- whole cache table on the primary.
--
-- Partial: only a `cached` row carries file ids (eviction clears them), so each
-- index holds the live cache, not every remote URL ever seen.
--
-- federated_media_cache is written on every proxied media view (the access
-- bump), so these are built CONCURRENTLY out of band first, under the same
-- names and definitions, and these statements pass over them:
--
--   CREATE INDEX CONCURRENTLY IF NOT EXISTS "federated_media_cache_oxy_file_id_idx" ON "federated_media_cache" USING btree ("oxy_file_id") WHERE "federated_media_cache"."oxy_file_id" IS NOT NULL;
--   CREATE INDEX CONCURRENTLY IF NOT EXISTS "federated_media_cache_poster_file_id_idx" ON "federated_media_cache" USING btree ("poster_file_id") WHERE "federated_media_cache"."poster_file_id" IS NOT NULL;
--
-- A failed CONCURRENTLY build leaves an INVALID index that IF NOT EXISTS would
-- skip; the guards below refuse it. DROP INDEX CONCURRENTLY it and build it
-- again before deploying.
CREATE INDEX IF NOT EXISTS "federated_media_cache_oxy_file_id_idx" ON "federated_media_cache" USING btree ("oxy_file_id") WHERE "federated_media_cache"."oxy_file_id" is not null;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "federated_media_cache_poster_file_id_idx" ON "federated_media_cache" USING btree ("poster_file_id") WHERE "federated_media_cache"."poster_file_id" is not null;--> statement-breakpoint
DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM pg_index i
    JOIN pg_class c ON c.oid = i.indexrelid
    JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = current_schema()
      AND c.relname = 'federated_media_cache_oxy_file_id_idx'
      AND NOT i.indisvalid
  ) THEN
    RAISE EXCEPTION 'federated_media_cache_oxy_file_id_idx is not valid. A CREATE INDEX CONCURRENTLY failed part-way; DROP INDEX CONCURRENTLY it and build it again before deploying.';
  END IF;
END $$;--> statement-breakpoint
DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM pg_index i
    JOIN pg_class c ON c.oid = i.indexrelid
    JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = current_schema()
      AND c.relname = 'federated_media_cache_poster_file_id_idx'
      AND NOT i.indisvalid
  ) THEN
    RAISE EXCEPTION 'federated_media_cache_poster_file_id_idx is not valid. A CREATE INDEX CONCURRENTLY failed part-way; DROP INDEX CONCURRENTLY it and build it again before deploying.';
  END IF;
END $$;
