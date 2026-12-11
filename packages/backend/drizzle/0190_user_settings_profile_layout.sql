-- oxy:deploy-phase=pre
-- How a profile's page at `/@<handle>` is laid out: 'standard' or 'publication'
-- (`ProfileLayout`, `@mention/shared-types/profileUrls`). NULL means the owner never
-- chose, and the page takes the default for the account's kind (an organization or a
-- channel is a publication), so nothing has to be backfilled for the default to apply.
-- user_settings is a hot table, so this is alone in its file: a nullable add with no
-- default is metadata-only, and the previous image never names the column.
ALTER TABLE "user_settings" ADD COLUMN "profile_layout" text;
