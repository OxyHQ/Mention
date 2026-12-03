/**
 * Whether a topic applies to what a reader searched for or opened.
 *
 * Matching is by WHOLE TERM, case- and diacritic-insensitive, so `México`
 * matches `mexico` and `example` does not match `counterexample`. A term inside
 * a longer run of letters is not a match; for scripts written without spaces
 * that means a term is found only where it stands alone, which errs towards not
 * showing a notice rather than showing one that does not belong.
 *
 * The term lists are filed by language for the people maintaining them. Every
 * list is matched against every query: a reader searching in one language is
 * routinely using another's name for a thing.
 */

import type { TopicContextSurface } from '@mention/shared-types';
import type { TopicConfig } from './topicSchema';

/** Lower case, accents removed, whitespace collapsed: the one spelling both sides are compared in. */
export function normalizeForMatch(value: string): string {
  return value.normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().replace(/\s+/g, ' ').trim();
}

const normalizeHashtag = (value: string) => normalizeForMatch(value).replace(/^#/, '');

const escapeRegExp = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** A term as a pattern that must stand between non-letters: `(?<!…)term(?!…)`. */
function wholeTermPattern(term: string): RegExp {
  const words = escapeRegExp(normalizeForMatch(term)).replace(/ /g, '\\s+');
  return new RegExp(`(?<![\\p{L}\\p{N}_])${words}(?![\\p{L}\\p{N}_])`, 'u');
}

const HASHTAG_IN_TEXT = /#([\p{L}\p{N}_]+)/gu;

export interface TopicMatchInput {
  surface: TopicContextSurface;
  /** The search text, or the name of the trend or feed being opened. */
  query?: string;
  /** The hashtag being opened, with or without `#`. */
  hashtag?: string;
}

export type TopicMatcher = (input: TopicMatchInput) => boolean;

/** Compiles a topic's rules once; the result is cheap to call per request. */
export function compileTopicMatcher(topic: TopicConfig): TopicMatcher {
  const surfaces = new Set<TopicContextSurface>(topic.match.surfaces);
  const hashtags = new Set(topic.match.hashtags.map(normalizeHashtag));
  const terms = Object.values(topic.match.terms)
    .flat()
    .map((term) => wholeTermPattern(term));

  return ({ surface, query, hashtag }) => {
    if (!surfaces.has(surface)) return false;
    if (hashtag !== undefined && hashtags.has(normalizeHashtag(hashtag))) return true;
    if (query === undefined) return false;

    const text = normalizeForMatch(query);
    if (terms.some((pattern) => pattern.test(text))) return true;
    for (const [, tag] of text.matchAll(HASHTAG_IN_TEXT)) {
      if (hashtags.has(tag)) return true;
    }
    return false;
  };
}
