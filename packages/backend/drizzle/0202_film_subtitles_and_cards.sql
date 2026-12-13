-- oxy:deploy-phase=pre
-- A catalog film's subtitle tracks and its own card covers (docs/film-catalog.md): nullable
-- columns on the small post_films table, metadata only; no running image reads or writes them
-- before the rollout.
ALTER TABLE "post_films" ADD COLUMN "card_landscape_file_id" text;--> statement-breakpoint
ALTER TABLE "post_films" ADD COLUMN "card_portrait_file_id" text;--> statement-breakpoint
ALTER TABLE "post_films" ADD COLUMN "subtitles" jsonb;