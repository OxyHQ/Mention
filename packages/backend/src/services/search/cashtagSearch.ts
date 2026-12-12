/**
 * A cashtag's search: a query that is one alias of a registry symbol (`$FAIR`, `⊜FAIR`, `#FairCoin`,
 * `FairCoin`) finds the posts that write it under ANY of its aliases, in one full-text query
 * (`fair or faircoin`). Every alias opens the same `$FAIR` page in the app, so every alias must find
 * the same posts. Any other query is searched as typed.
 */

import { cashtagForAlias, cashtagSearchQuery } from '@mention/shared-types';

/** The full-text query the posts lane runs for what the reader typed (operators already removed). */
export function postSearchTextQuery(textQuery: string): string {
  const entry = cashtagForAlias(textQuery);
  return entry ? cashtagSearchQuery(entry) : textQuery;
}
