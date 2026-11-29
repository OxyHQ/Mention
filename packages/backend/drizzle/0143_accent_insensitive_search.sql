-- oxy:deploy-phase=pre
-- Accent-insensitive search: "facu diaz" finds "Facu Díaz", and the reverse.
--
-- `mention_search_fold` is the one folding every substring search compares
-- through, on both sides (`src/db/schema/searchFold.ts`):
--
--   1. NFKD, so an accented letter is its base letter plus a combining mark, and
--      fullwidth and mathematical letters are plain ones;
--   2. drop the marks that are accents or vowel points: the combining diacritical
--      blocks (U+0300-036F, 1AB0-1AFF, 1DC0-1DFF, 20D0-20FF, FE20-FE2F), the
--      Hebrew points (0591-05C7, punctuation excluded) and the Arabic ones
--      (0610-061A, 064B-065F, 0670, 06D6-06ED, signs and digits excluded). The
--      kana voicing marks and the Indic and Thai vowel signs stay: they tell
--      words apart;
--   3. lower-case, after step 1 because `𝐃` has no lower case until it is `D`;
--   4. NFC, so Hangul syllables and voiced kana are whole characters again and a
--      term cannot match part of one.
--
-- No extension: `normalize`, `regexp_replace` and `lower` are core and
-- IMMUTABLE (`pg_proc.provolatile = 'i'`), which is what lets an index be built
-- on the function. `normalize` needs a UTF8 database.
--
-- `normalize` reorders a run of combining marks in O(n^2) and does not check for
-- interrupts: 1 MB of marks holds a core for minutes, past statement_timeout. So
-- no call sees more than 1000 characters. A longer text is folded in pieces of
-- 255, which bounds the whole function to linear time for every caller: index
-- writes, this migration over rows already stored, post bodies and terms. The
-- one difference: in such a long text, a character stored DECOMPOSED across a
-- piece boundary stays decomposed (accents are dropped either way).
--
-- Postgres takes IMMUTABLE as a promise: REPLACING any body below leaves the
-- indexes built on it silently stale. A different folding is a new function and
-- new indexes. `searchIndexes.test.ts` asserts the volatilities.
--
-- Both wrappers name the functions they call with `public.` because index
-- maintenance runs with a restricted `search_path`. `custom_feeds_search_fold`
-- exists because folding `keywords` needs `array_to_string`, which is only
-- STABLE (see 0038).
CREATE OR REPLACE FUNCTION mention_search_fold_piece(text)
RETURNS text
LANGUAGE sql
IMMUTABLE
PARALLEL SAFE
AS $$
  SELECT normalize(
    lower(
      regexp_replace(
        normalize($1, NFKD),
        '[\u0300-\u036f\u0591-\u05bd\u05bf\u05c1\u05c2\u05c4\u05c5\u05c7\u0610-\u061a\u064b-\u065f\u0670\u06d6-\u06dc\u06df-\u06e4\u06e7\u06e8\u06ea-\u06ed\u1ab0-\u1aff\u1dc0-\u1dff\u20d0-\u20ff\ufe20-\ufe2f]',
        '',
        'g'
      )
    ),
    NFC
  )
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION mention_search_fold(text)
RETURNS text
LANGUAGE plpgsql
IMMUTABLE
STRICT
PARALLEL SAFE
AS $$
BEGIN
  IF char_length($1) <= 1000 THEN
    RETURN public.mention_search_fold_piece($1);
  END IF;
  RETURN (
    SELECT string_agg(public.mention_search_fold_piece(piece[1]), '' ORDER BY position)
    FROM regexp_matches($1, '.{1,255}', 'g') WITH ORDINALITY AS pieces(piece, position)
  );
END
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION custom_feeds_search_fold(text, text, text[])
RETURNS text
LANGUAGE sql
IMMUTABLE
PARALLEL SAFE
AS $$
  SELECT public.mention_search_fold(
    coalesce($1, '') || ' ' || coalesce($2, '') || ' ' || coalesce(array_to_string($3, ' '), '')
  )
$$;
--> statement-breakpoint
-- The three tables are small and write-light (0040 built their first trigram
-- indexes in one transaction) and none is on the hot list, so these build here,
-- under the migrator's 3 s lock_timeout and 120 s statement_timeout. CREATE
-- INDEX takes SHARE: reads continue, writes to that table wait for the commit.
--
-- The 0040 indexes stay: the previous image still queries their expressions
-- while this release rolls out. A later release drops them.
CREATE INDEX IF NOT EXISTS "custom_feeds_search_fold_trgm_gin" ON "custom_feeds" USING gin (custom_feeds_search_fold("title", "description", "keywords") gin_trgm_ops);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "account_lists_search_fold_trgm_gin" ON "account_lists" USING gin (mention_search_fold(coalesce(title, '') || ' ' || coalesce(description, '')) gin_trgm_ops);--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "starter_packs_search_fold_trgm_gin" ON "starter_packs" USING gin (mention_search_fold(coalesce(name, '') || ' ' || coalesce(description, '')) gin_trgm_ops);
--> statement-breakpoint
-- An expression index has no statistics until its table is analyzed, and the
-- planner prices the new predicates blind until then.
ANALYZE "custom_feeds", "account_lists", "starter_packs";
