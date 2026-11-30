-- oxy:deploy-phase=pre
-- Widens trending.type with 'person' (an account many people are mentioning). Additive: the
-- previous image only ever writes the three old values, so it is unaffected. `trending` holds one
-- batch per half hour kept 90 days, a few thousand rows, so re-validating the constraint is
-- milliseconds.
ALTER TABLE "trending" DROP CONSTRAINT "trending_type_check";--> statement-breakpoint
ALTER TABLE "trending" ADD CONSTRAINT "trending_type_check" CHECK ("trending"."type" in ('hashtag', 'topic', 'entity', 'person'));
