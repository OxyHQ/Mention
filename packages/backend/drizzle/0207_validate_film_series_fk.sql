-- oxy:deploy-phase=pre
-- Validate the foreign key `0206_watch_series_and_ratings` added NOT VALID. Nothing else:
-- `VALIDATE CONSTRAINT` takes SHARE UPDATE EXCLUSIVE, so reads and writes keep going while
-- `post_films` is scanned. Every existing row satisfies it: `series_id` is new and null.
ALTER TABLE "post_films" VALIDATE CONSTRAINT "post_films_series_id_film_series_id_fk";
