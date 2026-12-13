-- oxy:deploy-phase=pre
-- Whether a film's page covers it until revealed (docs/film-catalog.md): a constant default on the small
-- post_films table, metadata only.
ALTER TABLE "post_films" ADD COLUMN "sensitive_content" boolean DEFAULT false NOT NULL;