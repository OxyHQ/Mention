-- oxy:deploy-phase=pre
-- Watch history and playlists (docs/api.mdx "Watch history", "Playlists"): four new, empty tables
-- and their indexes, built on zero rows. Their foreign keys to `posts` are added in 0179 (NOT
-- VALID) and validated in 0180, so this file takes no lock on any existing table.
CREATE TABLE "playlist_items" (
	"playlist_id" text NOT NULL,
	"post_id" text NOT NULL,
	"position" integer NOT NULL,
	"added_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "playlist_items_pkey" PRIMARY KEY("playlist_id","post_id"),
	CONSTRAINT "playlist_items_position_check" CHECK ("playlist_items"."position" >= 0)
);
--> statement-breakpoint
CREATE TABLE "playlists" (
	"id" text PRIMARY KEY NOT NULL,
	"owner_oxy_user_id" text NOT NULL,
	"kind" text DEFAULT 'playlist' NOT NULL,
	"title" text NOT NULL,
	"description" text,
	"visibility" text DEFAULT 'private' NOT NULL,
	"cover_post_id" text,
	"created_at" timestamp with time zone DEFAULT date_trunc('milliseconds', now()) NOT NULL,
	"updated_at" timestamp with time zone DEFAULT date_trunc('milliseconds', now()) NOT NULL,
	CONSTRAINT "playlists_kind_check" CHECK ("playlists"."kind" in ('playlist', 'watch_later')),
	CONSTRAINT "playlists_visibility_check" CHECK ("playlists"."visibility" in ('public', 'unlisted', 'private')),
	CONSTRAINT "playlists_watch_later_private_check" CHECK ("playlists"."kind" <> 'watch_later' or "playlists"."visibility" = 'private'),
	CONSTRAINT "playlists_title_check" CHECK (char_length("playlists"."title") between 1 and 150)
);
--> statement-breakpoint
CREATE TABLE "watch_history" (
	"oxy_user_id" text NOT NULL,
	"post_id" text NOT NULL,
	"media_index" smallint DEFAULT 0 NOT NULL,
	"position_sec" double precision NOT NULL,
	"duration_sec" double precision,
	"created_at" timestamp with time zone DEFAULT date_trunc('milliseconds', now()) NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "watch_history_pkey" PRIMARY KEY("oxy_user_id","post_id"),
	CONSTRAINT "watch_history_position_check" CHECK ("watch_history"."position_sec" >= 0),
	CONSTRAINT "watch_history_duration_check" CHECK ("watch_history"."duration_sec" is null or "watch_history"."duration_sec" > 0),
	CONSTRAINT "watch_history_media_index_check" CHECK ("watch_history"."media_index" >= 0)
);
--> statement-breakpoint
CREATE TABLE "watch_history_settings" (
	"oxy_user_id" text PRIMARY KEY NOT NULL,
	"paused" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT date_trunc('milliseconds', now()) NOT NULL,
	"updated_at" timestamp with time zone DEFAULT date_trunc('milliseconds', now()) NOT NULL
);
--> statement-breakpoint
ALTER TABLE "playlist_items" ADD CONSTRAINT "playlist_items_playlist_id_playlists_id_fk" FOREIGN KEY ("playlist_id") REFERENCES "public"."playlists"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "playlist_items_playlist_position_idx" ON "playlist_items" USING btree ("playlist_id","position","post_id");--> statement-breakpoint
CREATE INDEX "playlist_items_post_idx" ON "playlist_items" USING btree ("post_id");--> statement-breakpoint
CREATE INDEX "playlists_owner_recent_idx" ON "playlists" USING btree ("owner_oxy_user_id","created_at" DESC NULLS LAST,"id" DESC NULLS LAST);--> statement-breakpoint
CREATE UNIQUE INDEX "playlists_owner_watch_later_key" ON "playlists" USING btree ("owner_oxy_user_id") WHERE "playlists"."kind" = 'watch_later';--> statement-breakpoint
CREATE INDEX "watch_history_reader_recent_idx" ON "watch_history" USING btree ("oxy_user_id","updated_at" DESC NULLS LAST,"post_id" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "watch_history_post_idx" ON "watch_history" USING btree ("post_id");