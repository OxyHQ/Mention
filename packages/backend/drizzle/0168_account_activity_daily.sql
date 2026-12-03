-- oxy:deploy-phase=pre
-- Daily account activity summaries (#2371): 13 months of per-day insights for the accounts that
-- read them. Two new, empty tables: the previous image never names them, and their indexes are
-- built on zero rows.
CREATE TABLE "account_activity_daily" (
	"oxy_user_id" text NOT NULL,
	"day" date NOT NULL,
	"impressions" integer DEFAULT 0 NOT NULL,
	"views" integer DEFAULT 0 NOT NULL,
	"reach" integer DEFAULT 0 NOT NULL,
	"post_opens" integer DEFAULT 0 NOT NULL,
	"likes" integer DEFAULT 0 NOT NULL,
	"reposts" integer DEFAULT 0 NOT NULL,
	"replies" integer DEFAULT 0 NOT NULL,
	"quotes" integer DEFAULT 0 NOT NULL,
	"rolled_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "account_activity_daily_oxy_user_id_day_pk" PRIMARY KEY("oxy_user_id","day"),
	CONSTRAINT "account_activity_daily_nonnegative" CHECK ("account_activity_daily"."impressions" >= 0 and "account_activity_daily"."views" >= 0 and "account_activity_daily"."reach" >= 0 and "account_activity_daily"."post_opens" >= 0 and "account_activity_daily"."likes" >= 0 and "account_activity_daily"."reposts" >= 0 and "account_activity_daily"."replies" >= 0 and "account_activity_daily"."quotes" >= 0)
);
--> statement-breakpoint
CREATE TABLE "account_activity_rollup_accounts" (
	"oxy_user_id" text PRIMARY KEY NOT NULL,
	"requested_at" timestamp with time zone DEFAULT now() NOT NULL,
	"rolled_through" date,
	"failed_at" timestamp with time zone
);
--> statement-breakpoint
CREATE INDEX "account_activity_daily_day_idx" ON "account_activity_daily" USING btree ("day");--> statement-breakpoint
CREATE INDEX "account_activity_rollup_accounts_requested_at_idx" ON "account_activity_rollup_accounts" USING btree ("requested_at");