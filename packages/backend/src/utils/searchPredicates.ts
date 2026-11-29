/**
 * Mention's text-match predicates: how a term matches a column, and what
 * matches on each searchable non-post table, in ONE place.
 *
 * ## Matching
 *
 * Every match here ignores case, accents and compatibility forms: both the
 * column and the term go through the same SQL folding (`db/schema/searchFold.ts`)
 * before a substring `LIKE`.
 *
 * ## Why the predicate is the thing that gets shared, and not the query
 *
 * Each per-table predicate is a coarse, index-servable prefilter AND the exact
 * per-column matches as a recheck. Both halves are load-bearing and each has a
 * failure mode the other cannot catch:
 *
 * - Drop the prefilter and the answers stay CORRECT while the query silently
 *   goes back to a sequential scan. Nothing fails; only latency changes, which
 *   is the regression `__tests__/db/searchIndexes.test.ts` exists for.
 * - Drop the recheck and the query gets FASTER and quietly wrong, admitting
 *   rows that match only across a column boundary (`"alice bob"` matching the
 *   concatenation of a title and a description that share neither).
 *
 * A predicate written twice — once in a route, once in the overview — is two
 * places for one of those halves to go missing. The projection, the visibility
 * scope and the page window are NOT shared, deliberately: those genuinely
 * differ per surface (the overview wants five public rows, the tab wants a
 * paged window including the viewer's private ones), and forcing them through
 * one function would mean a parameter for every difference.
 *
 * The prefilter expressions are imported from the schema, never restated, so
 * the query and the index it is written against cannot drift.
 *
 * ## Why `utils/` and not `db/`
 *
 * These perform no I/O and hold no state; they only build `SQL` fragments, so
 * they are the same kind of thing as `utils/feedQueryBuilder.ts` (and as Oxy's
 * `utils/profileQuery.ts`, whose docblock gives the identical reason). The
 * placement is also enforced: `scripts/validate-architecture-boundaries.mjs`
 * refuses a route reaching into `db/`, because a route must go through a
 * service that owns the repository call — and it caught the first draft of this
 * file living under `db/search/`.
 */

import { and, or, sql, type SQL, type SQLWrapper } from 'drizzle-orm';
import { qualified } from '@oxy.so/db';

import {
  ACCOUNT_LISTS_SEARCH_FOLD,
  accountLists,
  starterPacks,
  STARTER_PACKS_SEARCH_FOLD,
} from '../db/schema/lists';
import { customFeeds, customFeedsSearchFoldSql } from '../db/schema/feeds';
import { searchFoldSql } from '../db/schema/searchFold';
import { truncateText } from './truncateText';

/** The longest term matched; a longer one matches on its beginning. */
export const SEARCH_TERM_MAX_LENGTH = 200;

/**
 * The `LIKE` pattern matching `term` anywhere inside an already-folded text.
 *
 * The term is escaped AFTER folding, in SQL: folding turns the fullwidth `％`,
 * `＿` and `＼` into the three characters `LIKE` treats as special, so a term
 * escaped beforehand would widen into a wildcard.
 *
 * A term that folds to nothing but spaces (a lone combining mark, a spacing
 * accent such as `´`) yields NULL, which matches no row — `%%` would match all
 * of them.
 *
 * The term is cut to {@link SEARCH_TERM_MAX_LENGTH} first: no route bounds it,
 * and the database may fold it once per row.
 */
function foldedContainsPattern(term: string): SQL {
  const folded = searchFoldSql(truncateText(term, SEARCH_TERM_MAX_LENGTH));
  return sql`(case when btrim(${folded}) <> '' then '%' || replace(replace(replace(${folded}, '\\', '\\\\'), '%', '\\%'), '_', '\\_') || '%' end)`;
}

/** `value` contains `term`, ignoring case, accents and compatibility forms. */
export function foldedContains(value: SQLWrapper, term: string): SQL {
  return sql`${searchFoldSql(value)} like ${foldedContainsPattern(term)}`;
}

/**
 * Any element of a `text[]` column contains `term`, which no operator on the
 * column itself can express. `unnest(NULL)` yields no rows, so a row with no
 * array simply does not match.
 *
 * Takes an already-{@link qualified} column: the reference is correlated.
 */
export function anyElementFoldedContains(column: SQL, term: string): SQL {
  return sql`exists (
    select 1 from unnest(${column}) as element
    where ${foldedContains(sql`element`, term)}
  )`;
}

/** `GET /lists?search=` — title and description, substring. */
export function accountListSearchPredicate(term: string): SQL {
  return and(
    // Written against the very expression `account_lists_search_fold_trgm_gin`
    // is built on, so Postgres answers it from the index instead of scanning.
    sql`${ACCOUNT_LISTS_SEARCH_FOLD} like ${foldedContainsPattern(term)}`,
    or(foldedContains(accountLists.title, term), foldedContains(accountLists.description, term)),
  ) as SQL;
}

/** `GET /starter-packs?search=` — name and description, substring. */
export function starterPackSearchPredicate(term: string): SQL {
  return and(
    sql`${STARTER_PACKS_SEARCH_FOLD} like ${foldedContainsPattern(term)}`,
    or(foldedContains(starterPacks.name, term), foldedContains(starterPacks.description, term)),
  ) as SQL;
}

/** `GET /feeds?search=` — title, description and any keyword, substring. */
export function customFeedSearchPredicate(term: string): SQL {
  return and(
    // Through the IMMUTABLE wrapper the index is built on. The wrapper exists
    // because `array_to_string` is only STABLE and cannot appear in an index
    // expression — see `drizzle/0143`.
    sql`${customFeedsSearchFoldSql(customFeeds.title, customFeeds.description, customFeeds.keywords)} like ${foldedContainsPattern(term)}`,
    or(
      foldedContains(customFeeds.title, term),
      foldedContains(customFeeds.description, term),
      anyElementFoldedContains(qualified(customFeeds.keywords), term),
    ),
  ) as SQL;
}
