-- oxy:deploy-phase=pre
-- Mention Watch's series and age ratings (docs/film-catalog.md): the `film_series` table, an
-- episode's series, season and number on its film block, the form of a title's age rating (a minimum age in years), and the
-- slugs Watch's own pages keep (`/watch/films`…), which no title may take. post_films holds a
-- handful of rows, so its CHECKs are added validated; its new foreign key is added NOT VALID and
-- validated by 0207 on its own. No running image writes an episode.
CREATE TABLE "film_series" (
	"id" text PRIMARY KEY NOT NULL,
	"title" text NOT NULL,
	"synopsis" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT date_trunc('milliseconds', now()) NOT NULL,
	"updated_at" timestamp with time zone DEFAULT date_trunc('milliseconds', now()) NOT NULL
);
--> statement-breakpoint
ALTER TABLE "post_films" DROP CONSTRAINT "post_films_kind_check";--> statement-breakpoint
ALTER TABLE "post_films" DROP CONSTRAINT "post_films_slug_check";--> statement-breakpoint
ALTER TABLE "post_films" ADD COLUMN "series_id" text;--> statement-breakpoint
ALTER TABLE "post_films" ADD COLUMN "season_number" integer;--> statement-breakpoint
ALTER TABLE "post_films" ADD COLUMN "episode_number" integer;--> statement-breakpoint
ALTER TABLE "post_films" ADD CONSTRAINT "post_films_series_id_film_series_id_fk" FOREIGN KEY ("series_id") REFERENCES "public"."film_series"("id") ON DELETE restrict ON UPDATE no action NOT VALID;--> statement-breakpoint
DO $$
BEGIN
  IF to_regclass('post_films_series_idx') IS NULL
     AND (SELECT reltuples FROM pg_class WHERE oid = to_regclass('post_films')) > 100000 THEN
    RAISE EXCEPTION 'post_films_series_idx must be built CONCURRENTLY out of band before this migration runs: post_films is too large to index inside a transaction. See packages/backend/src/db/prebuiltIndexGuard.ts.';
  END IF;
END $$;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "post_films_series_idx" ON "post_films" USING btree ("series_id");--> statement-breakpoint
ALTER TABLE "post_films" ADD CONSTRAINT "post_films_age_rating_check" CHECK ("post_films"."age_rating" is null or "post_films"."age_rating" ~ '^(0|[1-9][0-9]?)$');--> statement-breakpoint
ALTER TABLE "post_films" ADD CONSTRAINT "post_films_episode_check" CHECK (("post_films"."kind" = 'episode') = ("post_films"."series_id" is not null and "post_films"."episode_number" is not null));--> statement-breakpoint
ALTER TABLE "post_films" ADD CONSTRAINT "post_films_episode_number_check" CHECK (("post_films"."season_number" is null or "post_films"."season_number" > 0) and ("post_films"."episode_number" is null or "post_films"."episode_number" > 0));--> statement-breakpoint
ALTER TABLE "post_films" ADD CONSTRAINT "post_films_kind_check" CHECK ("post_films"."kind" in ('movie', 'short', 'episode'));--> statement-breakpoint
ALTER TABLE "post_films" ADD CONSTRAINT "post_films_slug_check" CHECK ("post_films"."slug" ~ '^[a-z0-9]+(-[a-z0-9]+)*$' and "post_films"."slug" ~ '[g-z]' and "post_films"."slug" not in ('films', 'documentaries', 'series', 'videos', 'clips', 'peliculas', 'documentales', 'kids', 'history', 'later', 'playlists', 'search'));