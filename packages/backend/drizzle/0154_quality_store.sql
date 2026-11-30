-- oxy:deploy-phase=pre
-- The quality judge's three tables: `post_quality` (the verdicts that differ from
-- the default), `account_quality` (an account's note) and `quality_signals`
-- (revocable outside judgements). Created empty; nothing is backfilled, and
-- nothing writes them until `QUALITY_STORE` leaves `off`. `posts` gets no column,
-- index or trigger.
--
-- LOCKS. The tables and their indexes are new. The two foreign keys take SHARE ROW
-- EXCLUSIVE on `posts`: reads continue; writes to `posts` wait while it is held,
-- and it waits for the writes already open. Nothing is scanned (the tables are
-- empty), so it is held for the commit alone, and they are the last statements
-- here for that reason. A wait past the migrator's 3 s lock_timeout rolls this
-- file back and retries it. An ordinary autovacuum of `posts` in the way is
-- cancelled by Postgres; an anti-wraparound vacuum or a CREATE INDEX CONCURRENTLY
-- on `posts` is not, and would exhaust the retries.
CREATE TABLE "account_quality" (
	"oxy_user_id" text PRIMARY KEY NOT NULL,
	"sample" smallint NOT NULL,
	"short_caption_images" smallint NOT NULL,
	"junk" smallint NOT NULL,
	"revision" smallint NOT NULL,
	"reviewed_at" timestamp with time zone NOT NULL,
	CONSTRAINT "account_quality_counts_check" CHECK ("account_quality"."sample" >= 0 and "account_quality"."short_caption_images" between 0 and "account_quality"."sample" and "account_quality"."junk" between 0 and "account_quality"."sample")
);
--> statement-breakpoint
CREATE TABLE "post_quality" (
	"post_id" text NOT NULL,
	"judge" text NOT NULL,
	"verdict" text NOT NULL,
	"reason" text,
	"revision" smallint NOT NULL,
	"judged_at" timestamp with time zone NOT NULL,
	CONSTRAINT "post_quality_pkey" PRIMARY KEY("post_id","judge"),
	CONSTRAINT "post_quality_judge_check" CHECK ("post_quality"."judge" in ('rules', 'vision')),
	CONSTRAINT "post_quality_verdict_check" CHECK ("post_quality"."verdict" in ('junk', 'keep')),
	CONSTRAINT "post_quality_rules_exception_check" CHECK ("post_quality"."judge" <> 'rules' or "post_quality"."verdict" = 'junk')
);
--> statement-breakpoint
CREATE TABLE "quality_signals" (
	"id" text PRIMARY KEY NOT NULL,
	"source" text NOT NULL,
	"source_ref" text NOT NULL,
	"verdict" text NOT NULL,
	"reason" text,
	"post_id" text,
	"subject_oxy_user_id" text,
	"actor_oxy_user_id" text,
	"revoked_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT date_trunc('milliseconds', now()) NOT NULL,
	"updated_at" timestamp with time zone DEFAULT date_trunc('milliseconds', now()) NOT NULL,
	CONSTRAINT "quality_signals_source_key" UNIQUE NULLS NOT DISTINCT("source","source_ref","actor_oxy_user_id"),
	CONSTRAINT "quality_signals_source_check" CHECK ("quality_signals"."source" in ('jury', 'viewer')),
	CONSTRAINT "quality_signals_verdict_check" CHECK ("quality_signals"."verdict" in ('junk', 'keep')),
	CONSTRAINT "quality_signals_subject_check" CHECK ("quality_signals"."post_id" is not null or "quality_signals"."subject_oxy_user_id" is not null),
	CONSTRAINT "quality_signals_actor_check" CHECK (("quality_signals"."source" = 'viewer') = ("quality_signals"."actor_oxy_user_id" is not null))
);
--> statement-breakpoint
CREATE INDEX "account_quality_reviewed_at_idx" ON "account_quality" USING btree ("reviewed_at");
--> statement-breakpoint
CREATE INDEX "account_quality_review_due_idx" ON "account_quality" USING btree ("reviewed_at") WHERE "account_quality"."junk" > 0;
--> statement-breakpoint
CREATE INDEX "quality_signals_post_id_idx" ON "quality_signals" USING btree ("post_id") WHERE "quality_signals"."post_id" is not null;
--> statement-breakpoint
CREATE INDEX "quality_signals_subject_idx" ON "quality_signals" USING btree ("subject_oxy_user_id") WHERE "quality_signals"."subject_oxy_user_id" is not null;
--> statement-breakpoint
CREATE INDEX "quality_signals_actor_idx" ON "quality_signals" USING btree ("actor_oxy_user_id") WHERE "quality_signals"."actor_oxy_user_id" is not null;
--> statement-breakpoint
ALTER TABLE "post_quality" ADD CONSTRAINT "post_quality_post_id_posts_id_fk" FOREIGN KEY ("post_id") REFERENCES "public"."posts"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "quality_signals" ADD CONSTRAINT "quality_signals_post_id_posts_id_fk" FOREIGN KEY ("post_id") REFERENCES "public"."posts"("id") ON DELETE cascade ON UPDATE no action;
