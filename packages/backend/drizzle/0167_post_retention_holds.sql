-- oxy:deploy-phase=pre
-- References that keep imported posts for good (federated retention). Expand
-- only: a new table, no index on an existing one and no foreign key.
CREATE TABLE "post_retention_holds" (
	"ref" text PRIMARY KEY NOT NULL,
	"created_at" timestamp with time zone DEFAULT date_trunc('milliseconds', now()) NOT NULL
);
