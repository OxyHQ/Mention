-- oxy:deploy-phase=pre
-- oxy:statement-timeout=180s
-- Statistics and the partial GIN index for `posts.audience_languages` (0239).
--
-- ANALYZE of the new column only: without statistics the planner prices
-- `audience_languages IS NULL` at 0.5% of the rows, where the truth is ~100%,
-- and every feed lane states that test (CONVENTIONS.md, "a new column a query
-- filters on is analyzed in the migration that adds it" — here the one after
-- it, so the ADD COLUMN's lock is not held while it samples). It samples 30k
-- rows under SHARE UPDATE EXCLUSIVE, which blocks no read or write.
--
-- The partial index is empty, but building it still reads the whole heap.
-- Prebuild it on a large database and check indisvalid before deploying:
-- CREATE INDEX CONCURRENTLY IF NOT EXISTS "posts_audience_languages_gin" ON "posts" USING gin ("audience_languages") WHERE "posts"."audience_languages" is not null;
-- The discovery language predicate is a disjunction over three arrays
-- (`readableInLanguagesSql`), and Postgres serves a disjunction with a BitmapOr
-- only when every arm has an index: without this one the lanes that use the
-- classification/translation GIN indexes today would lose that plan.
ANALYZE "posts" ("audience_languages");--> statement-breakpoint
DO $$
BEGIN
  IF to_regclass('posts_audience_languages_gin') IS NULL
     AND (SELECT reltuples FROM pg_class WHERE oid = to_regclass('posts')) > 100000 THEN
    RAISE EXCEPTION 'posts_audience_languages_gin must be built CONCURRENTLY out of band before this migration runs: posts is too large to index inside a transaction. See packages/backend/src/db/prebuiltIndexGuard.ts.';
  END IF;
END $$;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "posts_audience_languages_gin" ON "posts" USING gin ("audience_languages") WHERE "posts"."audience_languages" is not null;--> statement-breakpoint
DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM pg_index i
    JOIN pg_class c ON c.oid = i.indexrelid
    JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = current_schema()
      AND c.relname = 'posts_audience_languages_gin'
      AND NOT i.indisvalid
  ) THEN
    RAISE EXCEPTION 'posts_audience_languages_gin is not valid. A CREATE INDEX CONCURRENTLY failed part-way; DROP INDEX CONCURRENTLY it and build it again before deploying.';
  END IF;
END $$;
