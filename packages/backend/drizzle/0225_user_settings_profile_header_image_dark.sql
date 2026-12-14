-- oxy:deploy-phase=pre
-- The banner dark mode shows, beside the light one (`profile_header_image`). user_settings is a hot
-- table, so the add is alone in its file: a nullable column with no default is metadata-only. NULL
-- means the owner set none, and the light banner serves both schemes. 0226 makes the new column
-- count as a use of the file; its index waits for a release of its own (built CONCURRENTLY first).
ALTER TABLE "user_settings" ADD COLUMN "profile_header_image_dark" text;
