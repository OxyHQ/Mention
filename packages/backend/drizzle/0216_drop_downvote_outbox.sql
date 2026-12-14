-- oxy:deploy-phase=pre
-- Mention has no downvote (#2947), and the owner approved deleting what was stored (2026-12-14). The
-- engagement outbox: the events of the two retired kinds go, then the kind CHECK without them, NOT VALID
-- (validated in 0219, so the like path's inserts are not blocked by a scan). `pre` and safe under the
-- image serving: since #2947 it enqueues neither kind, and draining them now has no effect to deliver.
--
-- The vote-value columns (`payload_previous_value`, `payload_value`) and their CHECK stay in the table
-- for this release, nullable and undeclared: the image serving still names them in every insert, so
-- they are dropped by the next release's migration, once no running image declares them.
DELETE FROM "engagement_outbox" WHERE "kind" IN ('post.downvote', 'post.undownvote');--> statement-breakpoint
ALTER TABLE "engagement_outbox" DROP CONSTRAINT "engagement_outbox_kind_check";--> statement-breakpoint
ALTER TABLE "engagement_outbox" ADD CONSTRAINT "engagement_outbox_kind_check" CHECK ("engagement_outbox"."kind" in ('post.like', 'post.unlike', 'post.save', 'post.unsave')) NOT VALID;
