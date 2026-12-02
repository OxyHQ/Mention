-- oxy:deploy-phase=pre
-- One follower count per account per UTC day (#2371). A new, empty table: the previous image
-- never names it, and its indexes are built on zero rows.
CREATE TABLE "account_follower_daily" (
	"id" text PRIMARY KEY NOT NULL,
	"oxy_user_id" text NOT NULL,
	"day" date NOT NULL,
	"followers" integer NOT NULL,
	"following" integer,
	"sampled_at" timestamp with time zone DEFAULT now() NOT NULL,
	"source" text DEFAULT 'sample' NOT NULL,
	"requested_at" timestamp with time zone,
	CONSTRAINT "account_follower_daily_owner_day_key" UNIQUE("oxy_user_id","day"),
	CONSTRAINT "account_follower_daily_followers_check" CHECK ("account_follower_daily"."followers" >= 0),
	CONSTRAINT "account_follower_daily_following_check" CHECK ("account_follower_daily"."following" is null or "account_follower_daily"."following" >= 0),
	CONSTRAINT "account_follower_daily_source_check" CHECK ("account_follower_daily"."source" in ('sample', 'snapshot'))
);
--> statement-breakpoint
CREATE INDEX "account_follower_daily_sampled_at_idx" ON "account_follower_daily" USING btree ("sampled_at");--> statement-breakpoint
CREATE INDEX "account_follower_daily_requested_at_idx" ON "account_follower_daily" USING btree ("requested_at") WHERE "account_follower_daily"."requested_at" is not null;
