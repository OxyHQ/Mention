-- oxy:deploy-phase=post
-- posts is hot, so alone in its file: the contract half of 0218 (#2956). `stats_downvotes_count`, which
-- no image has declared since #2956 rolled out. Dropping a column is a catalog change; the lock is
-- brief and the migrator retries.
ALTER TABLE "posts" DROP COLUMN "stats_downvotes_count";
