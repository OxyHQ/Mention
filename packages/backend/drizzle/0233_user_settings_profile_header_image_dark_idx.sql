-- oxy:deploy-phase=pre
-- Who uses a file as a profile banner (`filesInUse` of the `profile_banner` entity, which the federated-media
-- deletion drain and Oxy's holders query ask) and which banner a deleted file was (`fileEvents`) look the
-- dark banner (`profile_header_image_dark`, 0227) up BY file id, as they look the light one up through
-- `user_settings_profile_header_image_idx` (0055). Partial: most accounts have none.
--
-- user_settings is a hot table, so this was built CONCURRENTLY out of band first (2026-12-14, 0.13 s, valid),
-- under the same name and definition, and this statement passes over it:
--
--   CREATE INDEX CONCURRENTLY IF NOT EXISTS "user_settings_profile_header_image_dark_idx" ON "user_settings" USING btree ("profile_header_image_dark") WHERE "user_settings"."profile_header_image_dark" is not null;
--
-- A failed CONCURRENTLY build leaves an INVALID index that IF NOT EXISTS would skip; the guard below refuses
-- it. DROP INDEX CONCURRENTLY it and build it again before deploying.
-- The prebuilt-index guard (packages/backend/src/db/prebuiltIndexGuard.ts) stops the deploy before any lock
-- when the index was not built out of band first on a table this large.
DO $$
BEGIN
  IF to_regclass('user_settings_profile_header_image_dark_idx') IS NULL
     AND (SELECT reltuples FROM pg_class WHERE oid = to_regclass('user_settings')) > 100000 THEN
    RAISE EXCEPTION 'user_settings_profile_header_image_dark_idx must be built CONCURRENTLY out of band before this migration runs: user_settings is too large to index inside a transaction. See packages/backend/src/db/prebuiltIndexGuard.ts.';
  END IF;
END $$;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "user_settings_profile_header_image_dark_idx" ON "user_settings" USING btree ("profile_header_image_dark") WHERE "user_settings"."profile_header_image_dark" is not null;--> statement-breakpoint
DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM pg_index i
    JOIN pg_class c ON c.oid = i.indexrelid
    JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = current_schema()
      AND c.relname = 'user_settings_profile_header_image_dark_idx'
      AND NOT i.indisvalid
  ) THEN
    RAISE EXCEPTION 'user_settings_profile_header_image_dark_idx is not valid. A CREATE INDEX CONCURRENTLY failed part-way; DROP INDEX CONCURRENTLY it and build it again before deploying.';
  END IF;
END $$;
