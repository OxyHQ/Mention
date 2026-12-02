-- oxy:deploy-phase=pre
-- Delivery ledger of a post pot (docs/boost.md) and the pause flag of a pot. New or tiny tables: the FK to posts
-- is NOT VALID (empty table) and validated in 0157; the flag is a constant-default add (metadata only).
CREATE TABLE "post_boost_impressions" (
	"post_id" text NOT NULL,
	"viewer_oxy_user_id" text NOT NULL,
	"day" date NOT NULL,
	"created_at" timestamp with time zone DEFAULT date_trunc('milliseconds', now()) NOT NULL,
	CONSTRAINT "post_boost_impressions_pk" PRIMARY KEY("post_id","viewer_oxy_user_id","day")
);
--> statement-breakpoint
ALTER TABLE "post_boost_pots" ADD COLUMN "delivery_paused" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "post_boost_impressions" ADD CONSTRAINT "post_boost_impressions_post_id_posts_id_fk" FOREIGN KEY ("post_id") REFERENCES "public"."posts"("id") ON DELETE cascade ON UPDATE no action NOT VALID;--> statement-breakpoint
CREATE INDEX "post_boost_impressions_viewer_idx" ON "post_boost_impressions" USING btree ("viewer_oxy_user_id","day");--> statement-breakpoint
CREATE INDEX "post_boost_impressions_post_day_idx" ON "post_boost_impressions" USING btree ("post_id","day");