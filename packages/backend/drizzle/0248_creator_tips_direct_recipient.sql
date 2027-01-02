-- oxy:deploy-phase=pre
-- A creator no longer links a Peable wallet: a tip resolves their wallet from their Oxy user id (docs/tips.md).
-- What the old link tables held moves to where it is read now, before the new image starts:
--   * a creator who had switched tips off keeps it off (`user_settings.tips_accept = false`); everyone else, and every
--     account that never linked, accepts tips by default;
--   * a tip keeps the Peable account its session names (`tips.peable_account_id`).
-- `creator_tip_accounts` stays, unread, for the previous image, and is dropped in the next release.
INSERT INTO "user_settings" ("id", "oxy_user_id", "tips_accept")
SELECT gen_random_uuid()::text, "oxy_user_id", false FROM "creator_tip_accounts" WHERE "enabled" = false
ON CONFLICT ("oxy_user_id") DO UPDATE SET "tips_accept" = false;--> statement-breakpoint
UPDATE "tips" SET "peable_account_id" = "a"."peable_account_id"
FROM "creator_tip_accounts" "a"
WHERE "a"."oxy_user_id" = "tips"."creator_oxy_user_id" AND "tips"."peable_account_id" IS NULL;
