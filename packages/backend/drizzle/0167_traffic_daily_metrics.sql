-- oxy:deploy-phase=pre
-- Anonymous daily traffic counters (OxyHQ/Mention#2371): profile visits and clicks on links inside
-- posts. Two new, empty tables with no viewer, IP, session or user-agent column. The FK to posts is
-- NOT VALID (the table is empty) and validated alone in 0168, so `posts` is held only for the commit.
CREATE TABLE "post_daily_link_metrics" (
	"post_id" text NOT NULL,
	"day" date NOT NULL,
	"link_clicks" integer DEFAULT 0 NOT NULL,
	"profile_visits" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "post_daily_link_metrics_post_id_day_pk" PRIMARY KEY("post_id","day"),
	CONSTRAINT "post_daily_link_metrics_nonnegative" CHECK ("post_daily_link_metrics"."link_clicks" >= 0 and "post_daily_link_metrics"."profile_visits" >= 0)
);
--> statement-breakpoint
CREATE TABLE "profile_daily_metrics" (
	"oxy_user_id" text NOT NULL,
	"day" date NOT NULL,
	"visits" integer DEFAULT 0 NOT NULL,
	CONSTRAINT "profile_daily_metrics_oxy_user_id_day_pk" PRIMARY KEY("oxy_user_id","day"),
	CONSTRAINT "profile_daily_metrics_nonnegative" CHECK ("profile_daily_metrics"."visits" >= 0)
);
--> statement-breakpoint
ALTER TABLE "post_daily_link_metrics" ADD CONSTRAINT "post_daily_link_metrics_post_id_posts_id_fk" FOREIGN KEY ("post_id") REFERENCES "public"."posts"("id") ON DELETE cascade ON UPDATE no action NOT VALID;--> statement-breakpoint
CREATE INDEX "post_daily_link_metrics_day_idx" ON "post_daily_link_metrics" USING btree ("day");--> statement-breakpoint
CREATE INDEX "profile_daily_metrics_day_idx" ON "profile_daily_metrics" USING btree ("day");