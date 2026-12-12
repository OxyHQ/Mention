-- oxy:deploy-phase=pre
-- A rendition's entities (mentions, links, hashtags, cashtags) by their offsets in its body, found once when the
-- body is written (`variantBodyColumns`, the one way a body is written), so a read serves `content.plainText` and
-- `content.facets` without scanning. NULL only on the rows written before this column: `backfillBodyFacets` fills
-- them, and reads scan those until it has.
--
-- A nullable add with no default is metadata-only, and the previous image never names the column.
ALTER TABLE "post_content_variants" ADD COLUMN "body_facets" jsonb;
