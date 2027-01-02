-- oxy:deploy-phase=pre
-- Whether people may tip this account (Settings → Tips, docs/tips.md). user_settings is a hot table, so the add is
-- alone in its file: a NOT NULL column with a constant default is metadata-only, and every existing account
-- reads as accepting tips, as the owner decided. The previous image never selects the column.
ALTER TABLE "user_settings" ADD COLUMN "tips_accept" boolean DEFAULT true NOT NULL;
