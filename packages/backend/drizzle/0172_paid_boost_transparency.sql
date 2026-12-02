-- oxy:deploy-phase=pre
CREATE TABLE "post_boost_ads" (
	"id" text PRIMARY KEY NOT NULL,
	"post_id" text NOT NULL,
	"author_oxy_user_id" text,
	"payer_oxy_user_id" text,
	"amount_minor" integer NOT NULL,
	"currency" text NOT NULL,
	"political" boolean NOT NULL,
	"parameters" text NOT NULL,
	"status" text NOT NULL,
	"starts_at" timestamp with time zone NOT NULL,
	"ends_at" timestamp with time zone NOT NULL,
	"ended_at" timestamp with time zone,
	"stop_reason" text,
	"withdrawal_deadline" timestamp with time zone,
	"withdrawal_requested_at" timestamp with time zone,
	"withdrawal_amount_micros" integer,
	"withdrawal_state" text,
	"withdrawal_id" text,
	"impressions" integer DEFAULT 0 NOT NULL,
	"reach" integer DEFAULT 0 NOT NULL,
	"impressions_by_day" jsonb DEFAULT '{}'::jsonb NOT NULL,
	CONSTRAINT "post_boost_ads_amount_check" CHECK ("post_boost_ads"."amount_minor" > 0 and "post_boost_ads"."currency" = 'EUR'),
	CONSTRAINT "post_boost_ads_political_check" CHECK (not "post_boost_ads"."political"),
	CONSTRAINT "post_boost_ads_status_check" CHECK ("post_boost_ads"."status" in ('active', 'paused', 'completed', 'removed_by_author', 'withdrawn')),
	CONSTRAINT "post_boost_ads_reach_check" CHECK ("post_boost_ads"."impressions" >= "post_boost_ads"."reach" and "post_boost_ads"."reach" >= 0)
);
--> statement-breakpoint
CREATE TABLE "post_boost_decisions" (
	"id" text PRIMARY KEY NOT NULL,
	"post_id" text NOT NULL,
	"requester_oxy_user_id" text,
	"reasons" text[] NOT NULL,
	"created_at" timestamp with time zone DEFAULT date_trunc('milliseconds', now()) NOT NULL
);
--> statement-breakpoint
ALTER TABLE "post_boost_contributions" DROP CONSTRAINT "post_boost_contributions_post_id_posts_id_fk";
--> statement-breakpoint
ALTER TABLE "post_boost_contributions" ALTER COLUMN "amount_fair" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "post_boost_contributions" ADD COLUMN "author_oxy_user_id" text;--> statement-breakpoint
ALTER TABLE "post_boost_contributions" ADD COLUMN "amount_minor" integer;--> statement-breakpoint
ALTER TABLE "post_boost_contributions" ADD COLUMN "currency" text;--> statement-breakpoint
ALTER TABLE "post_boost_contributions" ADD COLUMN "political" boolean;--> statement-breakpoint
ALTER TABLE "post_boost_contributions" ADD COLUMN "checkout_key" text;--> statement-breakpoint
ALTER TABLE "post_boost_contributions" ADD COLUMN "consent_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "post_boost_contributions" ADD COLUMN "immediate_start_acknowledged" boolean;--> statement-breakpoint
ALTER TABLE "post_boost_contributions" ADD COLUMN "terms_version" text;--> statement-breakpoint
ALTER TABLE "post_boost_contributions" ADD COLUMN "operation_key" text;--> statement-breakpoint
ALTER TABLE "post_boost_impressions" ADD COLUMN "ad_id" text;--> statement-breakpoint
ALTER TABLE "user_settings" ADD COLUMN "privacy_allow_boosts_from_others" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "user_settings" ADD COLUMN "privacy_hide_boosted_posts" boolean DEFAULT false NOT NULL;--> statement-breakpoint
CREATE INDEX "post_boost_ads_post_idx" ON "post_boost_ads" USING btree ("post_id","starts_at","id");--> statement-breakpoint
CREATE INDEX "post_boost_ads_payer_idx" ON "post_boost_ads" USING btree ("payer_oxy_user_id");--> statement-breakpoint
CREATE INDEX "post_boost_ads_author_idx" ON "post_boost_ads" USING btree ("author_oxy_user_id");--> statement-breakpoint
CREATE INDEX "post_boost_ads_ended_idx" ON "post_boost_ads" USING btree ("ended_at");--> statement-breakpoint
CREATE INDEX "post_boost_decisions_requester_idx" ON "post_boost_decisions" USING btree ("requester_oxy_user_id");--> statement-breakpoint
CREATE INDEX "post_boost_decisions_created_idx" ON "post_boost_decisions" USING btree ("created_at");