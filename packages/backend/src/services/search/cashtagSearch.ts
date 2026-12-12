/**
 * A cashtag's search: a query that is one alias of a registry symbol (`$FAIR`, `⊜FAIR`, `#FairCoin`,
 * `FairCoin`) finds the posts that write it under ANY of its aliases, and only those. Every alias opens
 * the same `$FAIR` page in the app, so every alias must find the same posts.
 *
 * Two parts, both inside the rendition's own match so the GIN index still finds the candidates:
 *
 *  - the full-text query of every alias's word (`fair | faircoin`) narrows to the renditions that
 *    could hold one, through `post_content_variants_search_gin`;
 *  - a recheck keeps only those that write the symbol: the stored cashtag facet (`$FAIR` and `⊜FAIR`
 *    are both stored as the FAIR cashtag) or one of the other aliases as a word of its own (`#FAIR`,
 *    `#FairCoin`, `FairCoin`, any case). The bare English word (`that's not fair`) is neither.
 *
 * Any other query is searched as typed.
 */

import { sql, type SQL } from 'drizzle-orm';
import { type CashtagDefinition, cashtagForAlias, cashtagSearchQuery } from '@mention/shared-types';
import { postContentVariants } from '../../db/schema/postContent';

/** What the posts lane matches for what the reader typed (operators already removed). */
export interface PostSearchTextMatch {
  /** The full-text query (`websearch_to_tsquery`'s input). */
  query: string;
  /** A recheck on the rendition, beside the full-text match: a cashtag's. */
  match?: SQL;
}

export function postSearchText(textQuery: string): PostSearchTextMatch {
  const entry = cashtagForAlias(textQuery);
  if (!entry) return { query: textQuery };
  return { query: cashtagSearchQuery(entry), match: cashtagRenditionMatchSql(entry) };
}

/** A regex (Postgres ARE) literal for `text`. */
const escapeAre = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * The aliases a body is read for as written: every one but those the scanner stores as the cashtag
 * facet (`$FAIR`, `⊜FAIR`), as one case-insensitive alternation bounded by non-word characters.
 */
export function cashtagAliasRegex(entry: CashtagDefinition): string | undefined {
  const written = entry.aliases.filter(
    (alias) => !alias.startsWith('$') && !(entry.sign && alias.startsWith(entry.sign)),
  );
  if (written.length === 0) return undefined;
  return `(^|[^[:alnum:]_])(${written.map((alias) => escapeAre(alias.toLowerCase())).join('|')})([^[:alnum:]_]|$)`;
}

/** The recheck: the rendition stores the symbol's cashtag facet, or writes another alias as a word. */
export function cashtagRenditionMatchSql(entry: CashtagDefinition): SQL {
  const facet = JSON.stringify([{ type: 'cashtag', tag: entry.symbol }]);
  const byFacet = sql`${postContentVariants.bodyFacets} @> ${facet}::jsonb`;
  const regex = cashtagAliasRegex(entry);
  if (!regex) return byFacet;
  return sql`(${byFacet} or ${postContentVariants.body} ~* ${regex})`;
}
