/**
 * The symbols a cashtag can name (`$FAIR`), as data: the one registry the server and the app read.
 *
 * Every spelling of a symbol is listed in its entry (`aliases`), and every reader goes through the
 * functions here: the text scanner stores the symbol's sign (`⊜FAIR`) as its cashtag, search opens
 * any alias as the cashtag's search and matches every alias in one query, and trending counts every
 * alias as the one term `$fair`. Nothing outside this file names a symbol; adding one is adding an
 * entry. The app's `Cashtags.bloom` reads the same entries, generated into `Sources/MentionTypes`.
 */

import {
  UNICODE_LETTER_RANGES,
  UNICODE_MARK_RANGES,
  UNICODE_NUMBER_RANGES,
} from './hashtagRanges.generated';

/** A symbol Mention knows by name. */
export interface CashtagDefinition {
  /** The ticker, upper case, without its `$`. */
  symbol: string;
  /** What the symbol is called: the label its search wears. */
  name: string;
  /** The name of the mark the app draws before it (a glyph of Bloom's icon set), when it has one. */
  icon?: string;
  /**
   * The symbol's own sign (FairCoin's ⊜, U+229C): a post's text may write it in the `$`'s place
   * (`⊜FAIR`), and the app draws it there; either way it is the same cashtag.
   */
  sign?: string;
  /** Whether Mention serves the symbol's market (`GET /faircoin/market`): its search opens with it. */
  market: boolean;
  /**
   * Every way a post or a search writes the symbol, matched case-insensitively on word
   * boundaries: each is the same cashtag in search and in trends.
   */
  aliases: string[];
}

/** What is not part of an alias's word: its sigil or sign. */
const NOT_WORD = new RegExp(`[^${UNICODE_LETTER_RANGES}${UNICODE_NUMBER_RANGES}]+`, 'gu');

/** The symbols Mention knows, FairCoin first. */
export const CASHTAG_REGISTRY: CashtagDefinition[] = [
  {
    symbol: 'FAIR',
    name: 'FairCoin',
    icon: 'faircoin',
    sign: '⊜',
    market: true,
    aliases: ['$FAIR', '⊜FAIR', '#FAIR', '#FairCoin', 'FairCoin'],
  },
];

/** The entry a cashtag names (`$FAIR`, `$fair`, `FAIR`), or undefined when Mention does not know it. */
export function cashtagSymbol(tag: string): CashtagDefinition | undefined {
  const wanted = tag.trim().replace(/^\$/, '').toUpperCase();
  if (!wanted) return undefined;
  return CASHTAG_REGISTRY.find((entry) => entry.symbol === wanted);
}

/** A letter, number, mark or `_`: what may not stand right before or after an alias. */
const WORD_CHAR = `[${UNICODE_LETTER_RANGES}${UNICODE_NUMBER_RANGES}${UNICODE_MARK_RANGES}_]`;

const escapeRegExp = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Every alias with its entry, longest first so a longer spelling wins where two start alike. */
function aliasEntries(): { alias: string; entry: CashtagDefinition }[] {
  return CASHTAG_REGISTRY.flatMap((entry) => entry.aliases.map((alias) => ({ alias, entry }))).sort(
    (left, right) => right.alias.length - left.alias.length,
  );
}

const aliasByLowerCase = new Map(
  aliasEntries().map(({ alias, entry }) => [alias.toLowerCase(), entry] as const),
);

/**
 * The entry a search query is about: a query that is one alias (`$FAIR`, `⊜FAIR`, `#FairCoin`,
 * `FairCoin`, any case) and nothing else. A word that merely spells a symbol (`FAIR`) is no alias.
 */
export function cashtagForAlias(query: string): CashtagDefinition | undefined {
  return aliasByLowerCase.get(query.trim().toLowerCase());
}

/** One alias found in a text. */
export interface CashtagAliasMatch {
  entry: CashtagDefinition;
  /** UTF-16 offsets of the alias as written. */
  start: number;
  end: number;
}

/**
 * Every alias in `text`, in reading order: case-insensitive, and only where it stands as a word of
 * its own (`US$FAIR` and `FairCoins` are none). Compiled per call, as the registry is tiny and a
 * shared `/g` instance would carry `lastIndex` between callers.
 */
export function findCashtagAliases(text: string | null | undefined): CashtagAliasMatch[] {
  if (!text) return [];
  const entries = aliasEntries();
  if (entries.length === 0) return [];
  const pattern = new RegExp(
    `(?<!${WORD_CHAR})(?:${entries.map(({ alias }) => `(${escapeRegExp(alias)})`).join('|')})(?!${WORD_CHAR})`,
    'giu',
  );
  const found: CashtagAliasMatch[] = [];
  for (const match of text.matchAll(pattern)) {
    const group = match.slice(1).findIndex((value) => value !== undefined);
    if (group < 0) continue;
    const start = match.index ?? 0;
    found.push({ entry: entries[group].entry, start, end: start + match[0].length });
  }
  return found;
}

/** The trend term every alias of `entry` counts as: its cashtag, lower case (`$fair`). */
export function cashtagTrendTerm(entry: CashtagDefinition): string {
  return `$${entry.symbol.toLowerCase()}`;
}

/** Whether a trend term is a cashtag's (`$fair`): only a cashtag's term starts with `$`. */
export function isCashtagTrendTerm(term: string): boolean {
  return term.startsWith('$') && term.length > 1;
}

/** The entry a trend term stands for (`$fair`), or undefined for any other term. */
export function cashtagForTrendTerm(term: string): CashtagDefinition | undefined {
  return isCashtagTrendTerm(term) ? cashtagSymbol(term) : undefined;
}

/**
 * The canonical hashtags (lower case, without `#`) that are aliases of a cashtag (`fair`,
 * `faircoin`): trending counts them as the cashtag's term, never as hashtags of their own.
 */
export function cashtagHashtagAliases(): string[] {
  const tags = CASHTAG_REGISTRY.flatMap((entry) =>
    entry.aliases
      .filter((alias) => alias.startsWith('#'))
      .map((alias) => alias.slice(1).toLowerCase()),
  );
  return [...new Set(tags)];
}

/** The entry a canonical hashtag (`faircoin`, `#FairCoin`) is an alias of, if any. */
export function cashtagForHashtag(tag: string): CashtagDefinition | undefined {
  const wanted = tag.replace(/^#/, '');
  return wanted ? cashtagForAlias(`#${wanted}`) : undefined;
}

/**
 * The full-text query that finds the candidates for a cashtag's posts under any alias, as one
 * `websearch_to_tsquery` input: each alias's word, without its sigil or sign, once (`fair or
 * faircoin`). It also finds the bare word (`not fair`): the backend's search rechecks each candidate
 * for the stored cashtag facet or a written alias (`services/search/cashtagSearch.ts`).
 */
export function cashtagSearchQuery(entry: CashtagDefinition): string {
  const words = entry.aliases
    .map((alias) => alias.replace(NOT_WORD, '').toLowerCase())
    .filter((word) => word.length > 0);
  return [...new Set(words)].join(' or ');
}

/**
 * The cashtags written with their sign (`⊜FAIR`), as a regex source for the text scanner: the sign
 * and the symbol in upper case, the way a `$` cashtag is written. Empty when no entry has a sign.
 */
export function signedCashtagSource(): string {
  const spellings = CASHTAG_REGISTRY.filter((entry) => entry.sign).map(
    (entry) => `${escapeRegExp(entry.sign ?? '')}${escapeRegExp(entry.symbol)}`,
  );
  return spellings.join('|');
}

/** The entry a sign-written cashtag (`⊜FAIR`) names. */
export function cashtagForSigned(raw: string): CashtagDefinition | undefined {
  return CASHTAG_REGISTRY.find((entry) => entry.sign && raw === `${entry.sign}${entry.symbol}`);
}
