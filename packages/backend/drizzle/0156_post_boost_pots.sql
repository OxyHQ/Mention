-- oxy:deploy-phase=pre
-- Money behind a post (docs/boost.md): its pot and the contributions paid into it. New, empty tables; the
-- foreign keys to posts are added NOT VALID (empty tables, nothing to scan) and validated in 0155.
CREATE TABLE "post_boost_contributions" (
	"id" text PRIMARY KEY NOT NULL,
	"post_id" text NOT NULL,
	"contributor_oxy_user_id" text NOT NULL,
	"amount_fair" bigint NOT NULL,
	"status" text DEFAULT 'pending_payment' NOT NULL,
	"payment_ref" text,
	"created_at" timestamp with time zone DEFAULT date_trunc('milliseconds', now()) NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "post_boost_contributions_status_check" CHECK ("post_boost_contributions"."status" in ('pending_payment', 'paid', 'canceled')),
	CONSTRAINT "post_boost_contributions_amount_check" CHECK ("post_boost_contributions"."amount_fair" > 0),
	CONSTRAINT "post_boost_contributions_paid_check" CHECK ("post_boost_contributions"."status" <> 'paid' or "post_boost_contributions"."payment_ref" is not null)
);
--> statement-breakpoint
CREATE TABLE "post_boost_pots" (
	"post_id" text PRIMARY KEY NOT NULL,
	"funded_fair" bigint DEFAULT 0 NOT NULL,
	"spent_fair" bigint DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT date_trunc('milliseconds', now()) NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "post_boost_pots_funded_check" CHECK ("post_boost_pots"."funded_fair" >= 0),
	CONSTRAINT "post_boost_pots_spent_check" CHECK ("post_boost_pots"."spent_fair" >= 0 and "post_boost_pots"."spent_fair" <= "post_boost_pots"."funded_fair")
);
--> statement-breakpoint
ALTER TABLE "post_boost_contributions" ADD CONSTRAINT "post_boost_contributions_post_id_posts_id_fk" FOREIGN KEY ("post_id") REFERENCES "public"."posts"("id") ON DELETE cascade ON UPDATE no action NOT VALID;--> statement-breakpoint
ALTER TABLE "post_boost_pots" ADD CONSTRAINT "post_boost_pots_post_id_posts_id_fk" FOREIGN KEY ("post_id") REFERENCES "public"."posts"("id") ON DELETE cascade ON UPDATE no action NOT VALID;--> statement-breakpoint
CREATE INDEX "post_boost_contributions_post_idx" ON "post_boost_contributions" USING btree ("post_id","created_at");--> statement-breakpoint
CREATE INDEX "post_boost_contributions_contributor_idx" ON "post_boost_contributions" USING btree ("contributor_oxy_user_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "post_boost_contributions_payment_ref_key" ON "post_boost_contributions" USING btree ("payment_ref") WHERE "post_boost_contributions"."payment_ref" is not null;