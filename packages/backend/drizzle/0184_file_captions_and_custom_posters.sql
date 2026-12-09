-- oxy:deploy-phase=pre
-- A video's caption tracks and custom poster, as Oxy reports them (Watch/Clips roadmap 1.7, 1.8):
--
--   oxy_file_captions              one new, empty table: a file's tracks, one row per language,
--                                  keyed by the Oxy file so every post that shows the video, and
--                                  every edit of it, shows the same tracks.
--   post_media.poster_revision,    the ready time of a poster the owner chose; NULL (every existing
--   post_variant_media.poster_revision  row) is the automatic poster.
--
-- Expand-only: the previous image never names either. ADD COLUMN of a nullable column without a
-- default touches no row, but it waits for in-flight writes to the media tables; refuse after 5 s
-- rather than queue every later write behind it.
SELECT set_config('mention.file_captions_lock_timeout', current_setting('lock_timeout'), true);
--> statement-breakpoint
SET LOCAL lock_timeout = '5s';
--> statement-breakpoint
CREATE TABLE "oxy_file_captions" (
	"file_id" text NOT NULL,
	"lang" text NOT NULL,
	"label" text NOT NULL,
	"auto" boolean NOT NULL,
	"ready_at" timestamp with time zone NOT NULL,
	"updated_at" timestamp with time zone DEFAULT date_trunc('milliseconds', now()) NOT NULL,
	CONSTRAINT "oxy_file_captions_pkey" PRIMARY KEY("file_id","lang"),
	CONSTRAINT "oxy_file_captions_lang_check" CHECK (length("oxy_file_captions"."lang") between 1 and 35),
	CONSTRAINT "oxy_file_captions_label_check" CHECK (length("oxy_file_captions"."label") between 1 and 200)
);
--> statement-breakpoint
ALTER TABLE "post_media" ADD COLUMN "poster_revision" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "post_variant_media" ADD COLUMN "poster_revision" timestamp with time zone;
--> statement-breakpoint
SELECT set_config('lock_timeout', current_setting('mention.file_captions_lock_timeout'), true);
