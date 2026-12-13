-- oxy:deploy-phase=pre
-- A catalog film's title logo ink (docs/film-catalog.md "Artwork"): a nullable column on the small
-- post_films table, and the inks measured from the published logos' files (their opaque pixels'
-- relative luminance against Mention's light and dark pages, 3:1), which the seed also writes.
ALTER TABLE "post_films" ADD COLUMN "logo_ink" text;--> statement-breakpoint
ALTER TABLE "post_films" ADD CONSTRAINT "post_films_logo_ink_check" CHECK ("post_films"."logo_ink" is null or "post_films"."logo_ink" in ('light', 'dark'));--> statement-breakpoint
UPDATE "post_films" SET "logo_ink" = 'light' WHERE "slug" IN ('pendatang', 'dreceres', 'paywall', 'sol-levante');
