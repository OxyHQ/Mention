-- oxy:deploy-phase=pre
-- Two new tables for Oxy's moderation directives (applied_moderation_directives, post_geo_restrictions): additive, so
-- the previous image, which never reads them, can keep serving while this applies.
CREATE TABLE "applied_moderation_directives" (
	"id" text PRIMARY KEY NOT NULL,
	"action" text NOT NULL,
	"entity_type" text NOT NULL,
	"entity_id" text NOT NULL,
	"supersedes_id" text,
	"outcome" text NOT NULL,
	"skipped_reason" text,
	"previous_post_status" text,
	"author_oxy_user_id" text,
	"statement_id" text,
	"effective_at" timestamp with time zone,
	"expires_at" timestamp with time zone,
	"applied_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_at" timestamp with time zone DEFAULT date_trunc('milliseconds', now()) NOT NULL,
	CONSTRAINT "applied_moderation_directives_action_check" CHECK ("applied_moderation_directives"."action" in ('restrict', 'geo_restrict', 'restore')),
	CONSTRAINT "applied_moderation_directives_outcome_check" CHECK ("applied_moderation_directives"."outcome" in ('applied', 'already', 'not_found'))
);
--> statement-breakpoint
CREATE TABLE "post_geo_restrictions" (
	"id" text PRIMARY KEY NOT NULL,
	"post_id" text NOT NULL,
	"countries" text[] NOT NULL,
	"directive_id" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT date_trunc('milliseconds', now()) NOT NULL,
	"lifted_at" timestamp with time zone,
	CONSTRAINT "post_geo_restrictions_directive_id_key" UNIQUE("directive_id"),
	CONSTRAINT "post_geo_restrictions_countries_check" CHECK (cardinality("post_geo_restrictions"."countries") > 0)
);
--> statement-breakpoint
ALTER TABLE "post_geo_restrictions" ADD CONSTRAINT "post_geo_restrictions_post_id_posts_id_fk" FOREIGN KEY ("post_id") REFERENCES "public"."posts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "post_geo_restrictions" ADD CONSTRAINT "post_geo_restrictions_directive_id_applied_moderation_directives_id_fk" FOREIGN KEY ("directive_id") REFERENCES "public"."applied_moderation_directives"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "applied_moderation_directives_entity_idx" ON "applied_moderation_directives" USING btree ("entity_type","entity_id","created_at");--> statement-breakpoint
CREATE INDEX "applied_moderation_directives_supersedes_idx" ON "applied_moderation_directives" USING btree ("supersedes_id");--> statement-breakpoint
CREATE INDEX "post_geo_restrictions_active_post_idx" ON "post_geo_restrictions" USING btree ("post_id") WHERE "post_geo_restrictions"."lifted_at" is null;