-- oxy:deploy-phase=pre
-- `likes.provenance`: NULL is a vote made on Mention, 'origin' one mirrored from
-- the post's network. `likes` is hot, so this is alone in its file.
--
-- Both statements change the catalog only: a nullable column with no default
-- rewrites nothing, and the NOT VALID check scans nothing (0152 validates it).
-- ACCESS EXCLUSIVE on `likes` for the commit alone; a wait past the migrator's
-- 3 s lock_timeout rolls this file back and retries it.
--
-- Existing rows stay NULL, mirrored ones included. Nothing is backfilled here.
ALTER TABLE "likes" ADD COLUMN "provenance" text;
--> statement-breakpoint
ALTER TABLE "likes" ADD CONSTRAINT "likes_provenance_check" CHECK ("likes"."provenance" in ('origin')) NOT VALID;
