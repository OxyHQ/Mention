-- oxy:deploy-phase=pre
-- A catalog film's title-logo layout (docs/film-catalog.md "Artwork"): where its logo sits and its
-- size, nullable, on the small post_films table (a few rows: the CHECKs scan nothing worth a lock).
ALTER TABLE "post_films" ADD COLUMN "logo_position" text;--> statement-breakpoint
ALTER TABLE "post_films" ADD COLUMN "logo_scale" real;--> statement-breakpoint
ALTER TABLE "post_films" ADD CONSTRAINT "post_films_logo_position_check" CHECK ("post_films"."logo_position" is null or "post_films"."logo_position" in ('left', 'center'));--> statement-breakpoint
ALTER TABLE "post_films" ADD CONSTRAINT "post_films_logo_scale_check" CHECK ("post_films"."logo_scale" is null or "post_films"."logo_scale" between 0.5 and 1.5);