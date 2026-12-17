-- oxy:deploy-phase=pre
-- Keep recent rank reads index-only. At the default 20% threshold
-- 350k dead tuples left only 28k of 74k pages marked all-visible.
-- Clean this small, frequently updated table at ~49k changes instead.
-- SET storage parameters takes SHARE UPDATE EXCLUSIVE, with no rewrite.
ALTER TABLE "post_engagement_ranks" SET (autovacuum_vacuum_scale_factor = 0.01, autovacuum_vacuum_insert_scale_factor = 0.01);
