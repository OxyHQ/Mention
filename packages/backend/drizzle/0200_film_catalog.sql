-- oxy:deploy-phase=pre
-- Mention Watch's film catalog: the `film` post type, the `catalog` post
-- visibility and `post_films`, each film post's film block (docs/film-catalog.md).
--
-- No running image writes `film` or `catalog`, so widening both CHECKs is safe
-- before the rollout. They are re-added NOT VALID (no scan of `posts` under the
-- ACCESS EXCLUSIVE lock) and validated by 0201 on its own. The new table is
-- empty, so its foreign key and index cost nothing.
CREATE TABLE "post_films" (
	"post_id" text PRIMARY KEY NOT NULL,
	"slug" text NOT NULL,
	"kind" text NOT NULL,
	"title" text NOT NULL,
	"synopsis" jsonb NOT NULL,
	"year" integer NOT NULL,
	"runtime_minutes" integer NOT NULL,
	"director" text NOT NULL,
	"genres" text[] DEFAULT '{}'::text[] NOT NULL,
	"video_file_id" text NOT NULL,
	"poster_file_id" text,
	"backdrop_file_id" text,
	"trailer_file_id" text,
	"title_logo_file_id" text,
	"license_name" text NOT NULL,
	"license_url" text NOT NULL,
	"attribution" text NOT NULL,
	"rights_source_url" text NOT NULL,
	"rights_licensor" text NOT NULL,
	"rights_license" text NOT NULL,
	"rights_notes" text,
	"allowed_countries" text[],
	"federate" boolean DEFAULT false NOT NULL,
	"catalog_status" text DEFAULT 'draft' NOT NULL,
	"featured_rank" integer,
	"created_at" timestamp with time zone DEFAULT date_trunc('milliseconds', now()) NOT NULL,
	"updated_at" timestamp with time zone DEFAULT date_trunc('milliseconds', now()) NOT NULL,
	CONSTRAINT "post_films_federate_check" CHECK ("post_films"."federate" = false),
	CONSTRAINT "post_films_kind_check" CHECK ("post_films"."kind" in ('movie', 'short')),
	CONSTRAINT "post_films_catalog_status_check" CHECK ("post_films"."catalog_status" in ('draft', 'published')),
	CONSTRAINT "post_films_slug_check" CHECK ("post_films"."slug" ~ '^[a-z0-9]+(-[a-z0-9]+)*$' and "post_films"."slug" ~ '[g-z]'),
	CONSTRAINT "post_films_year_check" CHECK ("post_films"."year" between 1870 and 2200),
	CONSTRAINT "post_films_runtime_check" CHECK ("post_films"."runtime_minutes" > 0)
);
--> statement-breakpoint
ALTER TABLE "posts" DROP CONSTRAINT "posts_type_check";--> statement-breakpoint
ALTER TABLE "posts" DROP CONSTRAINT "posts_visibility_check";--> statement-breakpoint
ALTER TABLE "post_films" ADD CONSTRAINT "post_films_post_id_posts_id_fk" FOREIGN KEY ("post_id") REFERENCES "public"."posts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "post_films_slug_key" ON "post_films" USING btree ("slug");--> statement-breakpoint
ALTER TABLE "posts" ADD CONSTRAINT "posts_type_check" CHECK ("posts"."type" in ('text', 'image', 'video', 'poll', 'boost', 'repost', 'quote', 'film')) NOT VALID;--> statement-breakpoint
ALTER TABLE "posts" ADD CONSTRAINT "posts_visibility_check" CHECK ("posts"."visibility" in ('public', 'followers_only', 'private', 'direct', 'catalog')) NOT VALID;