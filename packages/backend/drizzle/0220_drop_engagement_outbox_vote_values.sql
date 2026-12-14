-- oxy:deploy-phase=post
-- The contract half of 0216 (#2956): the outbox's vote-value columns and their CHECK, which no image
-- has declared since #2956 rolled out, so the image serving while this runs names neither in its
-- inserts or reads. `engagement_outbox` is not hot; dropping a column is a catalog change.
ALTER TABLE "engagement_outbox" DROP CONSTRAINT "engagement_outbox_values_check";--> statement-breakpoint
ALTER TABLE "engagement_outbox" DROP COLUMN "payload_previous_value";--> statement-breakpoint
ALTER TABLE "engagement_outbox" DROP COLUMN "payload_value";
