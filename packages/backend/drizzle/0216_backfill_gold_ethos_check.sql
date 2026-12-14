-- oxy:deploy-phase=pre
-- Copy the gold-check choices saved before 0215 added its twin column. Alone in its own
-- transaction, so it holds only the row locks of the few accounts that ever saved a choice.
UPDATE "user_settings"
SET "appearance_gold_ethos_check" = "appearance_gold_reputation_check"
WHERE "appearance_gold_reputation_check" IS NOT NULL
  AND "appearance_gold_ethos_check" IS DISTINCT FROM "appearance_gold_reputation_check";
