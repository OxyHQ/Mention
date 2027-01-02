-- oxy:deploy-phase=pre
-- Whether the licence of a Syra live room allows a post that attaches it to be boosted (docs/boost.md).
-- The table is new and empty, and no running image reads it, so the previous image keeps serving.
CREATE TABLE "syra_room_licenses" (
	"room_id" text PRIMARY KEY NOT NULL,
	"license_name" text,
	"allows_promotion" boolean NOT NULL,
	"checked_at" timestamp with time zone NOT NULL
);
