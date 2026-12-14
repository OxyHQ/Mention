-- oxy:deploy-phase=pre
-- The schema stops declaring `likes.value` and `likes_value_check`: with the stored downvotes gone
-- (0215) every row is 1, and a row is the like. Nothing is dropped here. The image serving still
-- names the column in every insert it makes, so dropping it before the rollout would fail its likes;
-- it stays, NOT NULL DEFAULT 1, which every insert of the new image takes, and the next release drops
-- it once no running image declares it.
SELECT 1;
