-- oxy:deploy-phase=pre
-- Who holds a federation media-cache file (db/federation/mediaCacheHolders.ts):
-- Oxy's holders query (files.holders_query, up to 2,000 ids a request) and the
-- eviction job's shared-file check look federated_media_cache rows up BY file
-- id. Without these indexes every such lookup is a sequential scan of the whole
-- cache table on the primary. Partial: only a `cached` row carries ids, so each
-- index is the size of the live cache, not of every URL ever seen.
--
-- federated_media_cache is written on every proxied media view (the access
-- bump), so build these CONCURRENTLY out of band first, under the same names
-- and definitions, and these statements pass over them:
--
--   CREATE INDEX CONCURRENTLY IF NOT EXISTS "federated_media_cache_oxy_file_id_idx" ON "federated_media_cache" USING btree ("oxy_file_id") WHERE "federated_media_cache"."oxy_file_id" is not null;
--   CREATE INDEX CONCURRENTLY IF NOT EXISTS "federated_media_cache_poster_file_id_idx" ON "federated_media_cache" USING btree ("poster_file_id") WHERE "federated_media_cache"."poster_file_id" is not null;
--
-- A failed CONCURRENTLY build leaves an INVALID index that IF NOT EXISTS would
-- skip; the guard below refuses it. DROP INDEX CONCURRENTLY it and build it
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
      AND c.relname IN ('federated_media_cache_oxy_file_id_idx', 'federated_media_cache_poster_file_id_idx')
      AND NOT i.indisvalid
  ) THEN
    RAISE EXCEPTION 'A federated_media_cache file id index is not valid. A CREATE INDEX CONCURRENTLY failed part-way; DROP INDEX CONCURRENTLY it and build it again before deploying.';
  END IF;
END $$;
