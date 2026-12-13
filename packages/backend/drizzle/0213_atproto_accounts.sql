-- oxy:deploy-phase=pre
-- Mention's own Bluesky accounts and the records written into them
-- (docs/bluesky-native.md). Two new, empty tables: no lock on any existing one.
CREATE TABLE "atproto_accounts" (
	"oxy_user_id" text PRIMARY KEY NOT NULL,
	"did" text,
	"handle" text NOT NULL,
	"username" text NOT NULL,
	"status" text DEFAULT 'provisioning' NOT NULL,
	"last_error" text,
	"created_at" timestamp with time zone DEFAULT date_trunc('milliseconds', now()) NOT NULL,
	"updated_at" timestamp with time zone DEFAULT date_trunc('milliseconds', now()) NOT NULL,
	CONSTRAINT "atproto_accounts_status_check" CHECK ("atproto_accounts"."status" in ('provisioning', 'active', 'deactivated', 'deleted'))
);
--> statement-breakpoint
CREATE TABLE "atproto_records" (
	"oxy_user_id" text NOT NULL,
	"collection" text NOT NULL,
	"subject" text NOT NULL,
	"rkey" text NOT NULL,
	"uri" text NOT NULL,
	"cid" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT date_trunc('milliseconds', now()) NOT NULL,
	"updated_at" timestamp with time zone DEFAULT date_trunc('milliseconds', now()) NOT NULL,
	CONSTRAINT "atproto_records_oxy_user_id_collection_subject_pk" PRIMARY KEY("oxy_user_id","collection","subject")
);
--> statement-breakpoint
ALTER TABLE "atproto_records" ADD CONSTRAINT "atproto_records_oxy_user_id_atproto_accounts_oxy_user_id_fk" FOREIGN KEY ("oxy_user_id") REFERENCES "public"."atproto_accounts"("oxy_user_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "atproto_accounts_did_key" ON "atproto_accounts" USING btree ("did");--> statement-breakpoint
CREATE UNIQUE INDEX "atproto_accounts_live_handle_key" ON "atproto_accounts" USING btree ("handle") WHERE "atproto_accounts"."status" <> 'deleted';--> statement-breakpoint
CREATE UNIQUE INDEX "atproto_records_uri_key" ON "atproto_records" USING btree ("uri");--> statement-breakpoint
CREATE INDEX "atproto_records_collection_subject_idx" ON "atproto_records" USING btree ("collection","subject");