-- oxy:deploy-phase=pre
-- A catalog film's opening titles, in seconds into the feature (docs/film-catalog.md "Skip intro"): two
-- nullable columns on the small post_films table, known together or not at all, so its CHECK is added validated.
ALTER TABLE "post_films" ADD COLUMN "intro_start" numeric;--> statement-breakpoint
ALTER TABLE "post_films" ADD COLUMN "intro_end" numeric;--> statement-breakpoint
ALTER TABLE "post_films" ADD CONSTRAINT "post_films_intro_check" CHECK (("post_films"."intro_start" is null) = ("post_films"."intro_end" is null) and ("post_films"."intro_start" is null or ("post_films"."intro_start" >= 0 and "post_films"."intro_end" > "post_films"."intro_start")));