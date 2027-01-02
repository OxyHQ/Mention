-- oxy:deploy-phase=pre
-- Creator tips in FairCoin (docs/tips.md): a creator's opt-in (their Peable connected account) and one row per
-- tip. Both tables are new and empty, and no running image reads them, so the previous image keeps serving.
CREATE TABLE "creator_tip_accounts" (
	"id" text PRIMARY KEY NOT NULL,
	"oxy_user_id" text NOT NULL,
	"peable_account_id" text NOT NULL,
	"network" text NOT NULL,
	"state" text DEFAULT 'pending' NOT NULL,
	"enabled" boolean DEFAULT true NOT NULL,
	"confirmed_at" timestamp with time zone,
	"synced_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT date_trunc('milliseconds', now()) NOT NULL,
	"updated_at" timestamp with time zone DEFAULT date_trunc('milliseconds', now()) NOT NULL,
	CONSTRAINT "creator_tip_accounts_network_check" CHECK ("creator_tip_accounts"."network" in ('testnet', 'mainnet')),
	CONSTRAINT "creator_tip_accounts_state_check" CHECK ("creator_tip_accounts"."state" in ('pending', 'active')),
	CONSTRAINT "creator_tip_accounts_confirmed_check" CHECK ("creator_tip_accounts"."state" <> 'active' or "creator_tip_accounts"."confirmed_at" is not null)
);--> statement-breakpoint
CREATE TABLE "tips" (
	"id" text PRIMARY KEY NOT NULL,
	"tipper_oxy_user_id" text NOT NULL,
	"creator_oxy_user_id" text NOT NULL,
	"post_id" text,
	"amount_fair_base_units" bigint NOT NULL,
	"network" text NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"idempotency_key" text NOT NULL,
	"peable_session_id" text,
	"peable_payment_intent_id" text,
	"settled_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT date_trunc('milliseconds', now()) NOT NULL,
	"updated_at" timestamp with time zone DEFAULT date_trunc('milliseconds', now()) NOT NULL,
	CONSTRAINT "tips_status_check" CHECK ("tips"."status" in ('pending', 'settled', 'failed', 'expired')),
	CONSTRAINT "tips_network_check" CHECK ("tips"."network" in ('testnet', 'mainnet')),
	CONSTRAINT "tips_amount_check" CHECK ("tips"."amount_fair_base_units" > 0),
	CONSTRAINT "tips_not_self_check" CHECK ("tips"."tipper_oxy_user_id" <> "tips"."creator_oxy_user_id"),
	CONSTRAINT "tips_settled_check" CHECK ("tips"."status" <> 'settled' or ("tips"."settled_at" is not null and "tips"."peable_session_id" is not null))
);--> statement-breakpoint
ALTER TABLE "tips" ADD CONSTRAINT "tips_post_id_posts_id_fk" FOREIGN KEY ("post_id") REFERENCES "public"."posts"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "creator_tip_accounts_oxy_user_key" ON "creator_tip_accounts" USING btree ("oxy_user_id");--> statement-breakpoint
CREATE UNIQUE INDEX "creator_tip_accounts_peable_account_key" ON "creator_tip_accounts" USING btree ("peable_account_id");--> statement-breakpoint
CREATE UNIQUE INDEX "tips_tipper_idempotency_key" ON "tips" USING btree ("tipper_oxy_user_id","idempotency_key");--> statement-breakpoint
CREATE UNIQUE INDEX "tips_peable_session_key" ON "tips" USING btree ("peable_session_id") WHERE "tips"."peable_session_id" is not null;--> statement-breakpoint
CREATE INDEX "tips_creator_idx" ON "tips" USING btree ("creator_oxy_user_id","created_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "tips_tipper_idx" ON "tips" USING btree ("tipper_oxy_user_id","created_at" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "tips_post_idx" ON "tips" USING btree ("post_id") WHERE "tips"."post_id" is not null;
