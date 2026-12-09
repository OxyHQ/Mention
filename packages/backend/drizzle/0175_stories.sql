-- oxy:deploy-phase=pre
-- Stories (`db/schema/stories.ts`): seven new, empty tables with their foreign keys and indexes,
-- built on zero rows. The previous image names none of them.
CREATE TABLE "stories" (
	"id" text PRIMARY KEY NOT NULL,
	"oxy_user_id" text NOT NULL,
	"kind" text NOT NULL,
	"media_id" text,
	"width" integer,
	"height" integer,
	"duration_sec" double precision,
	"alt" text,
	"text" text,
	"background" text,
	"fit" text DEFAULT 'cover' NOT NULL,
	"audience" text DEFAULT 'everyone' NOT NULL,
	"created_at" timestamp with time zone DEFAULT date_trunc('milliseconds', now()) NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	CONSTRAINT "stories_kind_check" CHECK ("stories"."kind" in ('image', 'video', 'text')),
	CONSTRAINT "stories_fit_check" CHECK ("stories"."fit" in ('cover', 'contain')),
	CONSTRAINT "stories_audience_check" CHECK ("stories"."audience" in ('everyone', 'followers', 'close_friends')),
	CONSTRAINT "stories_content_check" CHECK (("stories"."kind" = 'text' and "stories"."text" is not null) or ("stories"."kind" <> 'text' and "stories"."media_id" is not null))
);
--> statement-breakpoint
CREATE TABLE "story_close_friends" (
	"owner_oxy_user_id" text NOT NULL,
	"member_oxy_user_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT date_trunc('milliseconds', now()) NOT NULL,
	CONSTRAINT "story_close_friends_pkey" PRIMARY KEY("owner_oxy_user_id","member_oxy_user_id")
);
--> statement-breakpoint
CREATE TABLE "story_likes" (
	"story_id" text NOT NULL,
	"oxy_user_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT date_trunc('milliseconds', now()) NOT NULL,
	CONSTRAINT "story_likes_pkey" PRIMARY KEY("story_id","oxy_user_id")
);
--> statement-breakpoint
CREATE TABLE "story_mutes" (
	"user_id" text NOT NULL,
	"muted_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT date_trunc('milliseconds', now()) NOT NULL,
	CONSTRAINT "story_mutes_pkey" PRIMARY KEY("user_id","muted_id")
);
--> statement-breakpoint
CREATE TABLE "story_overlays" (
	"id" text PRIMARY KEY NOT NULL,
	"story_id" text NOT NULL,
	"position" integer NOT NULL,
	"kind" text NOT NULL,
	"x" double precision NOT NULL,
	"y" double precision NOT NULL,
	"text" text,
	"image" text,
	"url" text,
	"mentioned_oxy_user_id" text,
	"rotation" double precision DEFAULT 0 NOT NULL,
	CONSTRAINT "story_overlays_story_position_key" UNIQUE("story_id","position"),
	CONSTRAINT "story_overlays_kind_check" CHECK ("story_overlays"."kind" in ('text', 'sticker', 'link', 'mention')),
	CONSTRAINT "story_overlays_position_check" CHECK ("story_overlays"."x" >= 0 and "story_overlays"."x" <= 1 and "story_overlays"."y" >= 0 and "story_overlays"."y" <= 1),
	CONSTRAINT "story_overlays_mention_check" CHECK (("story_overlays"."kind" = 'mention') = ("story_overlays"."mentioned_oxy_user_id" is not null))
);
--> statement-breakpoint
CREATE TABLE "story_reactions" (
	"story_id" text NOT NULL,
	"oxy_user_id" text NOT NULL,
	"emoji" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT date_trunc('milliseconds', now()) NOT NULL,
	CONSTRAINT "story_reactions_pkey" PRIMARY KEY("story_id","oxy_user_id"),
	CONSTRAINT "story_reactions_emoji_check" CHECK (char_length("story_reactions"."emoji") between 1 and 16)
);
--> statement-breakpoint
CREATE TABLE "story_views" (
	"story_id" text NOT NULL,
	"viewer_oxy_user_id" text NOT NULL,
	"viewed_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "story_views_pkey" PRIMARY KEY("story_id","viewer_oxy_user_id")
);
--> statement-breakpoint
ALTER TABLE "story_likes" ADD CONSTRAINT "story_likes_story_id_stories_id_fk" FOREIGN KEY ("story_id") REFERENCES "public"."stories"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "story_overlays" ADD CONSTRAINT "story_overlays_story_id_stories_id_fk" FOREIGN KEY ("story_id") REFERENCES "public"."stories"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "story_reactions" ADD CONSTRAINT "story_reactions_story_id_stories_id_fk" FOREIGN KEY ("story_id") REFERENCES "public"."stories"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "story_views" ADD CONSTRAINT "story_views_story_id_stories_id_fk" FOREIGN KEY ("story_id") REFERENCES "public"."stories"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "stories_author_expiry_idx" ON "stories" USING btree ("oxy_user_id","expires_at");--> statement-breakpoint
CREATE INDEX "stories_expires_at_idx" ON "stories" USING btree ("expires_at");--> statement-breakpoint
CREATE INDEX "story_close_friends_member_idx" ON "story_close_friends" USING btree ("member_oxy_user_id");--> statement-breakpoint
CREATE INDEX "story_views_story_recent_idx" ON "story_views" USING btree ("story_id","viewed_at" DESC NULLS LAST);