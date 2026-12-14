-- oxy:deploy-phase=pre
-- The schema stops declaring `posts.stats_downvotes_count`, which nothing has read or written since
-- #2947. Nothing is dropped here: the image serving still selects every declared column of `posts`
-- (`getTableColumns(posts)`) and names it in its inserts, so the column stays, NOT NULL DEFAULT 0,
-- and the next release drops it once no running image declares it.
SELECT 1;
