-- oxy:deploy-phase=pre
-- A catalog film's license as data (docs/film-catalog.md "Licences"): nullable columns or constant
-- defaults on the small post_films table, metadata only; the seed backfills them.
ALTER TABLE "post_films" ADD COLUMN "license_id" text;--> statement-breakpoint
ALTER TABLE "post_films" ADD COLUMN "source_url" text;--> statement-breakpoint
ALTER TABLE "post_films" ADD COLUMN "attribution_text" text;--> statement-breakpoint
ALTER TABLE "post_films" ADD COLUMN "rights_holder" text;--> statement-breakpoint
ALTER TABLE "post_films" ADD COLUMN "allows_commercial" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "post_films" ADD COLUMN "allows_derivatives" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "post_films" ADD COLUMN "share_alike" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "post_films" ADD COLUMN "age_rating" text;--> statement-breakpoint
ALTER TABLE "post_films" ADD COLUMN "permission_doc_url" text;--> statement-breakpoint
ALTER TABLE "post_films" ADD COLUMN "permission_scope" text[] DEFAULT '{}'::text[] NOT NULL;--> statement-breakpoint
ALTER TABLE "post_films" ADD COLUMN "non_monetized_lock" boolean DEFAULT false NOT NULL;