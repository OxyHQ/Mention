-- oxy:deploy-phase=pre
-- Story highlights (`db/schema/stories.ts`): two new, empty tables with their indexes, built on zero
-- rows. The previous image names neither.
--
-- LOCKS. The two foreign keys to `stories` take SHARE ROW EXCLUSIVE on it until commit: reads go
-- on, a story being posted waits for the commit alone (the new tables are empty, so nothing is
-- scanned). Give up after one second, not the migrator's three, and be retried.
SET LOCAL lock_timeout = '1s';
--> statement-breakpoint
CREATE TABLE "story_highlight_items" (
	"highlight_id" text NOT NULL,
	"story_id" text NOT NULL,
	"position" integer NOT NULL,
	CONSTRAINT "story_highlight_items_pkey" PRIMARY KEY("highlight_id","story_id"),
	CONSTRAINT "story_highlight_items_position_check" CHECK ("story_highlight_items"."position" >= 0)
);
--> statement-breakpoint
CREATE TABLE "story_highlights" (
	"id" text PRIMARY KEY NOT NULL,
	"oxy_user_id" text NOT NULL,
	"title" text NOT NULL,
	"cover_story_id" text,
	"cover_media_id" text,
	"created_at" timestamp with time zone DEFAULT date_trunc('milliseconds', now()) NOT NULL,
	"updated_at" timestamp with time zone DEFAULT date_trunc('milliseconds', now()) NOT NULL,
	CONSTRAINT "story_highlights_title_check" CHECK (char_length("story_highlights"."title") between 1 and 30),
	CONSTRAINT "story_highlights_cover_check" CHECK ("story_highlights"."cover_story_id" is null or "story_highlights"."cover_media_id" is null)
);
--> statement-breakpoint
ALTER TABLE "story_highlight_items" ADD CONSTRAINT "story_highlight_items_highlight_id_story_highlights_id_fk" FOREIGN KEY ("highlight_id") REFERENCES "public"."story_highlights"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "story_highlight_items" ADD CONSTRAINT "story_highlight_items_story_id_stories_id_fk" FOREIGN KEY ("story_id") REFERENCES "public"."stories"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "story_highlights" ADD CONSTRAINT "story_highlights_cover_story_id_stories_id_fk" FOREIGN KEY ("cover_story_id") REFERENCES "public"."stories"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "story_highlight_items_story_idx" ON "story_highlight_items" USING btree ("story_id");--> statement-breakpoint
CREATE INDEX "story_highlights_author_recent_idx" ON "story_highlights" USING btree ("oxy_user_id","created_at" DESC NULLS LAST,"id" DESC NULLS LAST);
