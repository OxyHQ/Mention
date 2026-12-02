-- oxy:deploy-phase=pre
-- Statistics for `likes.provenance` (0151): a new column a query filters on is
-- analyzed in the release that adds it (`db/schema/CONVENTIONS.md`). Without
-- them the planner assumes 0.5% of rows are `provenance IS NULL`, when every
-- existing row is. In its own file so 0151's exclusive lock is not held while
-- this samples. ANALYZE takes SHARE UPDATE EXCLUSIVE: reads and writes continue.
ANALYZE "likes" ("provenance");
