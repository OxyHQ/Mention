-- oxy:deploy-phase=pre
-- Pinned reply and creator heart (docs/api.mdx "Posts"): two new, empty tables and their
-- indexes, built on zero rows. Their foreign keys to `posts` are added in 0182 (NOT VALID) and
-- validated in 0183, so this file takes no lock on any existing table.
CREATE TABLE "post_creator_hearts" (
	"reply_id" text PRIMARY KEY NOT NULL,
	"post_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT date_trunc('milliseconds', now()) NOT NULL,
	CONSTRAINT "post_creator_hearts_not_self_check" CHECK ("post_creator_hearts"."post_id" <> "post_creator_hearts"."reply_id")
);
--> statement-breakpoint
CREATE TABLE "post_reply_pins" (
	"post_id" text PRIMARY KEY NOT NULL,
	"reply_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT date_trunc('milliseconds', now()) NOT NULL,
	CONSTRAINT "post_reply_pins_not_self_check" CHECK ("post_reply_pins"."post_id" <> "post_reply_pins"."reply_id")
);
--> statement-breakpoint
CREATE INDEX "post_creator_hearts_post_idx" ON "post_creator_hearts" USING btree ("post_id");--> statement-breakpoint
CREATE INDEX "post_reply_pins_reply_idx" ON "post_reply_pins" USING btree ("reply_id");