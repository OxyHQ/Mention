-- oxy:deploy-phase=pre
-- A catalog film's localized title logos and backdrop pool (docs/film-catalog.md "Artwork"), nullable on the
-- small post_films table, and the rotation's daily per-variant counts (a new, empty table).
CREATE TABLE "film_artwork_stats" (
	"film_post_id" text NOT NULL,
	"day" date NOT NULL,
	"artwork_key" text NOT NULL,
	"surface" text NOT NULL,
	"event" text NOT NULL,
	"count" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "film_artwork_stats_pkey" PRIMARY KEY("film_post_id","day","artwork_key","surface","event"),
	CONSTRAINT "film_artwork_stats_surface_check" CHECK ("film_artwork_stats"."surface" in ('hero', 'landscape', 'page')),
	CONSTRAINT "film_artwork_stats_event_check" CHECK ("film_artwork_stats"."event" in ('click', 'play')),
	CONSTRAINT "film_artwork_stats_count_check" CHECK ("film_artwork_stats"."count" >= 0),
	CONSTRAINT "film_artwork_stats_key_check" CHECK ("film_artwork_stats"."artwork_key" ~ '^[a-z0-9-]{1,32}$')
);
--> statement-breakpoint
ALTER TABLE "post_films" ADD COLUMN "title_logos" jsonb;--> statement-breakpoint
ALTER TABLE "post_films" ADD COLUMN "backdrop_pool" jsonb;--> statement-breakpoint
ALTER TABLE "film_artwork_stats" ADD CONSTRAINT "film_artwork_stats_film_post_id_post_films_post_id_fk" FOREIGN KEY ("film_post_id") REFERENCES "public"."post_films"("post_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "film_artwork_stats_day_idx" ON "film_artwork_stats" USING btree ("day");