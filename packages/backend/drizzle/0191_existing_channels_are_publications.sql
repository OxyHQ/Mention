-- oxy:deploy-phase=post
-- Mention channels are retired as a concept: an existing channel account becomes a
-- profile laid out as a publication (the page its `/c/<handle>` had, now at
-- `/@<handle>`). A channel's settings row is the one whose `channel_account_sign_posts`
-- is NOT NULL (NULL there means "not a channel", see the schema), so those rows say so
-- explicitly. A channel with no settings row needs nothing: `defaultProfileLayout`
-- already makes a channel a publication, which is also why this changes nothing a
-- reader sees today; it records the choice so it no longer depends on the default.
--
-- Additive and reversible: only rows whose owner never chose are touched. To undo:
--   UPDATE "user_settings" SET "profile_layout" = NULL
--   WHERE "channel_account_sign_posts" IS NOT NULL AND "profile_layout" = 'publication';
-- (which also clears a later explicit 'publication' on those rows: identical to the
-- default for a channel).
--
-- Post-deploy, after 0190 added the column: a handful of rows, each a row lock that
-- no reader waits on; refuse after 5 s rather than queue behind a long writer.
-- The migrator runs every file in one transaction, so the previous timeout is put back.
SELECT set_config('mention.profile_layout_lock_timeout', current_setting('lock_timeout'), true);
--> statement-breakpoint
SET LOCAL lock_timeout = '5s';
--> statement-breakpoint
UPDATE "user_settings"
SET "profile_layout" = 'publication'
WHERE "channel_account_sign_posts" IS NOT NULL AND "profile_layout" IS NULL;
--> statement-breakpoint
SELECT set_config('lock_timeout', current_setting('mention.profile_layout_lock_timeout'), true);
