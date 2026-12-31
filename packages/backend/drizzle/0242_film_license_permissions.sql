-- oxy:deploy-phase=pre
-- What each catalog film's license allows, stored on its film block (docs/film-catalog.md "Licences").
-- `post_films` is a few dozen rows, so the rewrite the generated columns need is instant, and the
-- previous image, which never reads or writes these columns, keeps serving while this applies.
--
-- `requires_attribution` is written by the seed from the license table (default true: owed); CC0 and
-- the Public Domain Mark are the two that owe none, backfilled here for the titles already stored.
-- `allows_ads`, `allows_paywall` and `allows_promotion` are DERIVED by the database from the columns
-- that decide them (`db/schema/filmMonetization.ts`), so every title already stored has them as soon
-- as this applies and no seed run or later edit of its lock or written permission can leave them stale.
ALTER TABLE "post_films" ADD COLUMN "requires_attribution" boolean DEFAULT true NOT NULL;--> statement-breakpoint
UPDATE "post_films" SET "requires_attribution" = false WHERE "license_id" IN ('CC0-1.0', 'PDM');--> statement-breakpoint
ALTER TABLE "post_films" ADD COLUMN "allows_ads" boolean GENERATED ALWAYS AS (non_monetized_lock = false AND (allows_commercial OR (NULLIF(BTRIM(permission_doc_url), '') IS NOT NULL AND 'ads' = ANY(permission_scope)))) STORED NOT NULL;--> statement-breakpoint
ALTER TABLE "post_films" ADD COLUMN "allows_paywall" boolean GENERATED ALWAYS AS (non_monetized_lock = false AND (allows_commercial OR (NULLIF(BTRIM(permission_doc_url), '') IS NOT NULL AND 'paid' = ANY(permission_scope)))) STORED NOT NULL;--> statement-breakpoint
ALTER TABLE "post_films" ADD COLUMN "allows_promotion" boolean GENERATED ALWAYS AS (non_monetized_lock = false AND (allows_commercial OR (NULLIF(BTRIM(permission_doc_url), '') IS NOT NULL AND 'promotion' = ANY(permission_scope)))) STORED NOT NULL;
