-- oxy:deploy-phase=pre
-- Whether an account may be shown as a trending person because others mention it.
-- user_settings is a hot table, so this is alone in its file: a constant-default NOT NULL
-- add is metadata-only, and the previous image never names the column.
ALTER TABLE "user_settings" ADD COLUMN "privacy_show_in_trends" boolean DEFAULT true NOT NULL;
