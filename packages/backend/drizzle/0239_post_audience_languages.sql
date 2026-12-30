-- oxy:deploy-phase=pre
-- The languages an author targets a post at (`feedLanguage.ts`). NULL is
-- untargeted, which every existing post is, so nothing is backfilled.
--
-- Alone in its file because `posts` is hot: a nullable column without a
-- default is a metadata-only add (no rewrite), so the ACCESS EXCLUSIVE lock is
-- held only for the catalog change, under the migrator's 3 s lock_timeout.
-- Its statistics and its index follow in 0240.
ALTER TABLE "posts" ADD COLUMN IF NOT EXISTS "audience_languages" text[];
