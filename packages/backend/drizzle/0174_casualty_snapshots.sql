-- oxy:deploy-phase=pre
-- The casualty figures a topic context notice states (#2496): one new, empty table and its index,
-- built on zero rows. The previous image never names it.
CREATE TABLE "casualty_snapshots" (
	"id" text PRIMARY KEY NOT NULL,
	"series" text NOT NULL,
	"source" text NOT NULL,
	"killed" integer NOT NULL,
	"children" integer NOT NULL,
	"injured" integer NOT NULL,
	"last_update" date NOT NULL,
	"children_last_update" date,
	"fetched_at" timestamp with time zone DEFAULT now() NOT NULL,
	"payload_hash" text,
	CONSTRAINT "casualty_snapshots_nonnegative" CHECK ("casualty_snapshots"."killed" >= 0 and "casualty_snapshots"."children" >= 0 and "casualty_snapshots"."injured" >= 0)
);
--> statement-breakpoint
CREATE INDEX "casualty_snapshots_series_latest_idx" ON "casualty_snapshots" USING btree ("series","last_update" DESC NULLS LAST,"fetched_at" DESC NULLS LAST);
--> statement-breakpoint
-- The one seed row: the OCHA figures of 18 Nov 2026, from Legal's verified file. The notice serves the
-- latest row, so this is what it states until the sync stores the first answer of the public API; it is
-- not read from any file at request time. The children breakdown is Legal's, dated 7 Oct 2026.
INSERT INTO "casualty_snapshots" ("id", "series", "source", "killed", "children", "injured", "last_update", "children_last_update")
VALUES (gen_random_uuid()::text, 'gaza', 'ocha', 74710, 21976, 176131, '2026-11-18', '2026-10-07');
