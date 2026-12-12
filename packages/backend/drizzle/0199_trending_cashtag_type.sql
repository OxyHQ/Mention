-- oxy:deploy-phase=pre
-- Widens trending.type with 'cashtag' (a symbol of the cashtag registry, `$fair`, counted under every
-- spelling of it). Additive: no row changes, and the previous image only ever writes the four old
-- values, so it is unaffected. `trending` holds one batch per half hour kept 90 days, a few thousand
-- rows, so re-validating the constraint is milliseconds.
ALTER TABLE "trending" DROP CONSTRAINT "trending_type_check";--> statement-breakpoint
ALTER TABLE "trending" ADD CONSTRAINT "trending_type_check" CHECK ("trending"."type" in ('hashtag', 'topic', 'entity', 'person', 'cashtag'));
