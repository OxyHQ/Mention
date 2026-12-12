-- oxy:deploy-phase=pre
-- A rendition's entities (mentions, links, hashtags, cashtags) by their offsets in its body, found once when the
-- body is written (`toStoredFacets`), so a read serves `content.plainText` and `content.facets` without scanning.
-- NULL is "not computed": the reader scans as before, and `backfillBodyFacets` fills the existing rows.
--
-- A nullable add with no default is metadata-only, and the previous image never names the column.
ALTER TABLE "post_content_variants" ADD COLUMN "body_facets" jsonb;--> statement-breakpoint
-- Facets point into one exact body. A write that changes `body` without writing `body_facets` (the one-shot repair
-- scripts update bodies with direct SQL) clears them, so a read never draws offsets into text that is gone; the
-- backfill fills them again. The application writes both together and is untouched by this.
-- CREATE OR REPLACE FUNCTION takes no table lock.
CREATE OR REPLACE FUNCTION "post_content_variants_clear_stale_facets"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  NEW.body_facets := NULL;
  RETURN NEW;
END;
$$;--> statement-breakpoint
-- CREATE TRIGGER takes SHARE ROW EXCLUSIVE on `post_content_variants` for the few milliseconds of the catalog change,
-- under the migrator's lock_timeout (a lost race is retried). It fires only for an UPDATE naming `body` whose body
-- really changed while its facets did not.
CREATE TRIGGER "post_content_variants_body_facets_stale"
BEFORE UPDATE OF "body" ON "post_content_variants"
FOR EACH ROW
WHEN (NEW.body IS DISTINCT FROM OLD.body AND NEW.body_facets IS NOT DISTINCT FROM OLD.body_facets)
EXECUTE FUNCTION "post_content_variants_clear_stale_facets"();
