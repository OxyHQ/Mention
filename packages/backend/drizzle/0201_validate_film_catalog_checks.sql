-- oxy:deploy-phase=pre
-- Validate the two CHECKs `0200_film_catalog` re-added NOT VALID. Nothing else:
-- `VALIDATE CONSTRAINT` takes SHARE UPDATE EXCLUSIVE, so reads and writes keep
-- going while `posts` is scanned. Every existing row satisfies both: each
-- widened list is a superset of the one it replaced.
ALTER TABLE "posts" VALIDATE CONSTRAINT "posts_type_check";--> statement-breakpoint
ALTER TABLE "posts" VALIDATE CONSTRAINT "posts_visibility_check";
