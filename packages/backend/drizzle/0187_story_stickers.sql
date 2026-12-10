-- oxy:deploy-phase=pre
-- Story stickers (`db/schema/stories.ts`). A layer gains its size, a photo's or a GIF's Oxy file and
-- its kind's settings (jsonb), and its kind CHECK is widened to the new sticker kinds. A story gains
-- the second colour of its gradient, and its content CHECK lets words on a colour be made of layers
-- alone (the request rule, `parseCreateStory`, still asks for words or a layer). Six new tables keep
-- readers' responses (poll votes, slider values, question answers, countdown reminders), the stories
-- that answer an "Add yours" sticker, and who unlocked a reveal. The previous image writes only rows
-- the widened CHECKs still hold, and never reads the new columns or tables.
--
-- LOCKS. The new tables are empty. Each ADD COLUMN is a catalog change (nullable, or `scale`'s
-- constant default: no rewrite); each re-added CHECK scans `stories` or `story_overlays` (young,
-- small tables) under ACCESS EXCLUSIVE, and each new foreign key takes a brief SHARE ROW EXCLUSIVE
-- on `stories` or `story_overlays`. Give up after one second, not the migrator's three, and be
-- retried.
SET LOCAL lock_timeout = '1s';
--> statement-breakpoint
CREATE TABLE "story_add_yours" (
	"response_story_id" text PRIMARY KEY NOT NULL,
	"overlay_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT date_trunc('milliseconds', now()) NOT NULL
);
--> statement-breakpoint
CREATE TABLE "story_countdown_reminders" (
	"overlay_id" text NOT NULL,
	"oxy_user_id" text NOT NULL,
	"ends_at" timestamp with time zone NOT NULL,
	"notified_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT date_trunc('milliseconds', now()) NOT NULL,
	CONSTRAINT "story_countdown_reminders_pkey" PRIMARY KEY("overlay_id","oxy_user_id")
);
--> statement-breakpoint
CREATE TABLE "story_poll_votes" (
	"overlay_id" text NOT NULL,
	"oxy_user_id" text NOT NULL,
	"option" smallint NOT NULL,
	"created_at" timestamp with time zone DEFAULT date_trunc('milliseconds', now()) NOT NULL,
	CONSTRAINT "story_poll_votes_pkey" PRIMARY KEY("overlay_id","oxy_user_id"),
	CONSTRAINT "story_poll_votes_option_check" CHECK ("story_poll_votes"."option" >= 0 and "story_poll_votes"."option" < 4)
);
--> statement-breakpoint
CREATE TABLE "story_question_answers" (
	"id" text PRIMARY KEY NOT NULL,
	"overlay_id" text NOT NULL,
	"oxy_user_id" text NOT NULL,
	"text" text NOT NULL,
	"hidden" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT date_trunc('milliseconds', now()) NOT NULL,
	CONSTRAINT "story_question_answers_text_check" CHECK (char_length("story_question_answers"."text") between 1 and 200)
);
--> statement-breakpoint
CREATE TABLE "story_reveal_unlocks" (
	"story_id" text NOT NULL,
	"oxy_user_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT date_trunc('milliseconds', now()) NOT NULL,
	CONSTRAINT "story_reveal_unlocks_pkey" PRIMARY KEY("story_id","oxy_user_id")
);
--> statement-breakpoint
CREATE TABLE "story_slider_values" (
	"overlay_id" text NOT NULL,
	"oxy_user_id" text NOT NULL,
	"value" double precision NOT NULL,
	"created_at" timestamp with time zone DEFAULT date_trunc('milliseconds', now()) NOT NULL,
	CONSTRAINT "story_slider_values_pkey" PRIMARY KEY("overlay_id","oxy_user_id"),
	CONSTRAINT "story_slider_values_value_check" CHECK ("story_slider_values"."value" >= 0 and "story_slider_values"."value" <= 1)
);
--> statement-breakpoint
ALTER TABLE "stories" DROP CONSTRAINT "stories_content_check";--> statement-breakpoint
ALTER TABLE "story_overlays" DROP CONSTRAINT "story_overlays_kind_check";--> statement-breakpoint
ALTER TABLE "stories" ADD COLUMN "background_end" text;--> statement-breakpoint
ALTER TABLE "story_overlays" ADD COLUMN "scale" double precision DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE "story_overlays" ADD COLUMN "media_id" text;--> statement-breakpoint
ALTER TABLE "story_overlays" ADD COLUMN "data" jsonb;--> statement-breakpoint
ALTER TABLE "story_add_yours" ADD CONSTRAINT "story_add_yours_response_story_id_stories_id_fk" FOREIGN KEY ("response_story_id") REFERENCES "public"."stories"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "story_add_yours" ADD CONSTRAINT "story_add_yours_overlay_id_story_overlays_id_fk" FOREIGN KEY ("overlay_id") REFERENCES "public"."story_overlays"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "story_countdown_reminders" ADD CONSTRAINT "story_countdown_reminders_overlay_id_story_overlays_id_fk" FOREIGN KEY ("overlay_id") REFERENCES "public"."story_overlays"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "story_poll_votes" ADD CONSTRAINT "story_poll_votes_overlay_id_story_overlays_id_fk" FOREIGN KEY ("overlay_id") REFERENCES "public"."story_overlays"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "story_question_answers" ADD CONSTRAINT "story_question_answers_overlay_id_story_overlays_id_fk" FOREIGN KEY ("overlay_id") REFERENCES "public"."story_overlays"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "story_reveal_unlocks" ADD CONSTRAINT "story_reveal_unlocks_story_id_stories_id_fk" FOREIGN KEY ("story_id") REFERENCES "public"."stories"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "story_slider_values" ADD CONSTRAINT "story_slider_values_overlay_id_story_overlays_id_fk" FOREIGN KEY ("overlay_id") REFERENCES "public"."story_overlays"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "story_add_yours_overlay_recent_idx" ON "story_add_yours" USING btree ("overlay_id","created_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "story_countdown_reminders_due_idx" ON "story_countdown_reminders" USING btree ("ends_at") WHERE "story_countdown_reminders"."notified_at" is null;--> statement-breakpoint
CREATE INDEX "story_countdown_reminders_user_idx" ON "story_countdown_reminders" USING btree ("oxy_user_id");--> statement-breakpoint
CREATE INDEX "story_poll_votes_user_idx" ON "story_poll_votes" USING btree ("oxy_user_id");--> statement-breakpoint
CREATE INDEX "story_question_answers_overlay_recent_idx" ON "story_question_answers" USING btree ("overlay_id","created_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "story_question_answers_user_idx" ON "story_question_answers" USING btree ("oxy_user_id");--> statement-breakpoint
CREATE INDEX "story_reveal_unlocks_user_idx" ON "story_reveal_unlocks" USING btree ("oxy_user_id");--> statement-breakpoint
CREATE INDEX "story_slider_values_user_idx" ON "story_slider_values" USING btree ("oxy_user_id");--> statement-breakpoint
ALTER TABLE "stories" ADD CONSTRAINT "stories_content_check" CHECK (("stories"."kind" = 'text') or ("stories"."kind" in ('image', 'video') and "stories"."media_id" is not null) or ("stories"."kind" = 'post' and "stories"."shared_post_id" is not null));--> statement-breakpoint
ALTER TABLE "story_overlays" ADD CONSTRAINT "story_overlays_scale_check" CHECK ("story_overlays"."scale" >= 0.2 and "story_overlays"."scale" <= 5);--> statement-breakpoint
ALTER TABLE "story_overlays" ADD CONSTRAINT "story_overlays_kind_check" CHECK ("story_overlays"."kind" in ('text', 'sticker', 'link', 'mention', 'hashtag', 'location', 'music', 'photo', 'gif', 'emoji', 'avatar', 'poll', 'question', 'slider', 'countdown', 'add_yours', 'reveal', 'drawing', 'reply'));