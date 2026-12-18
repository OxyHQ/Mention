-- oxy:deploy-phase=pre
-- A new column with a constant default: additive and instant, so the previous image, which never reads or writes it,
-- can keep serving while this applies (post_films is a few dozen rows).
ALTER TABLE "post_films" ADD COLUMN "spoken_audio_languages" text[] DEFAULT '{}'::text[] NOT NULL;
