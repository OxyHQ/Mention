-- oxy:deploy-phase=pre
-- A new nullable column and a CHECK that only constrains it: additive, so the previous image, which never reads or writes it,
-- can keep serving while this applies (post_films is a few dozen rows).
ALTER TABLE "post_films" ADD COLUMN "audio_tracks" jsonb;--> statement-breakpoint
ALTER TABLE "post_films" ADD CONSTRAINT "post_films_audio_tracks_check" CHECK ("post_films"."audio_tracks" is null or (jsonb_typeof("post_films"."audio_tracks") = 'array' and jsonb_array_length("post_films"."audio_tracks") >= 2 and ("post_films"."audio_tracks" -> 0 ->> 'original') = 'true' and "post_films"."audio_tracks" -> 0 ->> 'kind' = 'original'));