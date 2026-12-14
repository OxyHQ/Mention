-- oxy:deploy-phase=post
-- likes is hot, so alone in its file: the contract half of 0217 (#2956). `value` and its CHECK, which
-- no image has declared since #2956 rolled out (0215 deleted the stored downvotes, so every row was 1).
-- Dropping a column is a catalog change; the lock is brief and the migrator retries.
ALTER TABLE "likes" DROP CONSTRAINT "likes_value_check";--> statement-breakpoint
ALTER TABLE "likes" DROP COLUMN "value";
