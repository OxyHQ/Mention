-- oxy:deploy-phase=pre
-- Whether a video has an audio track, from Oxy's probe (`hasAudio` in POST /assets/service/by-ids).
-- NULL until Oxy probed the file; false makes the video GIF-like (`isGifLikeMedia`), so no Videos
-- lane recommends it. Filled by the media enrichment and by `backfillMediaMetadata`.
-- A nullable add with no default is metadata-only on both tables, and the previous image never
-- names the column.
ALTER TABLE "post_media" ADD COLUMN "has_audio" boolean;--> statement-breakpoint
ALTER TABLE "post_variant_media" ADD COLUMN "has_audio" boolean;