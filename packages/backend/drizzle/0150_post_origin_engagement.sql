-- oxy:deploy-phase=pre
-- `post_origin_engagement`: the engagement totals an imported post's own network
-- reports, apart from `posts.stats_*`. Created empty; nothing is backfilled.
--
-- fillfactor 80 and no index but the primary key, so refreshes and local likes
-- are HOT updates (drizzle declares neither). The primary key is the only thing
-- the cascade from `posts` needs.
--
-- LOCKS. The table is new. Its foreign key takes SHARE ROW EXCLUSIVE on `posts`:
-- reads continue; writes to `posts` wait while it is held, and it waits for the
-- writes already open. Nothing is scanned (the table is empty), so it is held for
-- the commit alone, and it is the last statement here for that reason. A wait
-- past the migrator's 3 s lock_timeout rolls this file back and retries it. An
-- ordinary autovacuum of `posts` in the way is cancelled by Postgres; an
-- anti-wraparound vacuum or a CREATE INDEX CONCURRENTLY on `posts` is not, and
-- would exhaust the retries.
CREATE TABLE "post_origin_engagement" (
	"post_id" text PRIMARY KEY NOT NULL,
	"source" text NOT NULL,
	"likes" integer,
	"reposts" integer,
	"replies" integer,
	"quotes" integer,
	"included_likes" integer DEFAULT 0 NOT NULL,
	"included_reposts" integer DEFAULT 0 NOT NULL,
	"local_likes" integer DEFAULT 0 NOT NULL,
	"observed_at" timestamp with time zone NOT NULL,
	"miss_count" smallint DEFAULT 0 NOT NULL,
	CONSTRAINT "post_origin_engagement_source_check" CHECK ("post_origin_engagement"."source" in ('atproto', 'activitypub', 'x')),
	CONSTRAINT "post_origin_engagement_counts_check" CHECK ("post_origin_engagement"."likes" >= 0 and "post_origin_engagement"."reposts" >= 0 and "post_origin_engagement"."replies" >= 0 and "post_origin_engagement"."quotes" >= 0 and "post_origin_engagement"."included_likes" >= 0 and "post_origin_engagement"."included_reposts" >= 0 and "post_origin_engagement"."local_likes" >= 0 and "post_origin_engagement"."miss_count" >= 0)
) WITH (fillfactor = 80);
--> statement-breakpoint
ALTER TABLE "post_origin_engagement" ADD CONSTRAINT "post_origin_engagement_post_id_posts_id_fk" FOREIGN KEY ("post_id") REFERENCES "public"."posts"("id") ON DELETE cascade ON UPDATE no action;
