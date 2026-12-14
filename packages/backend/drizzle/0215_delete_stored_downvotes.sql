-- oxy:deploy-phase=pre
-- The downvotes stored before Mention retired them (#2947) are deleted, as the owner approved on
-- 2026-12-14. Data only, so `likes` (hot) takes row locks and no table lock; `value` itself is dropped
-- by the next release, once no running image declares it (0217).
-- `pre`, before the image that no longer filters on `value` rolls out: the image serving (#2947)
-- already treats these rows as nothing, so deleting them under it changes no answer.
-- No counter counted them (`stats_likes_count` and `local_likes` hold only likes), so nothing else
-- moves. The delete reads the whole table, so it may take longer than the default.
-- oxy:statement-timeout=900s
DELETE FROM "likes" WHERE "value" = -1;
