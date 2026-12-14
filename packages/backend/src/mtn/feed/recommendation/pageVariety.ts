/**
 * Variety on a page of strangers: one copy of a near-identical text, and a bound
 * on how much of the page one author, one trending story or one topic takes.
 *
 * Every key is structural (who wrote it, which words repeat, which story or topic
 * it was filed under), so no viewpoint is favoured. The same budget applies to
 * every story, whichever side a post takes.
 */

import { MtnConfig } from '@mention/shared-types';
import { countLetters, ownText } from '../../../services/quality/postShape';

/** One thing a page holds: a post, or a thread slice. */
export interface VarietyUnit {
  /** Posts this unit adds per author. */
  authors: ReadonlyMap<string, number>;
  /** The body compared for copies. */
  text: string;
  source?: string;
  story?: string;
  topic?: string;
  /** The reader chose this author: counted, never held back. */
  exempt: boolean;
}

export type VarietyVerdict = 'accept' | 'duplicate' | 'author' | 'story' | 'topic' | 'source';

/** Enough of a body to recognise a copy by. */
const COMPARED_CHARACTERS = 2000;
const WORD = /(?:\p{L}\p{M}*)+/gu;

interface TextPrint {
  authors: ReadonlyMap<string, number>;
  exact: string;
  shingles: ReadonlySet<string>;
}

function printOf(unit: VarietyUnit): TextPrint | undefined {
  const config = MtnConfig.feed.recommendationQuality.pageVariety.nearDuplicate;
  const words = ownText(unit.text.slice(0, COMPARED_CHARACTERS)).toLowerCase().match(WORD) ?? [];
  const exact = words.join(' ');
  const proseWords = words.filter((word) => word.length >= 3);
  const shingles = new Set<string>();
  for (let i = 0; i + config.shingleWords <= proseWords.length; i += 1) {
    shingles.add(proseWords.slice(i, i + config.shingleWords).join(' '));
  }
  if (countLetters(exact) < config.minExactLetters && shingles.size < config.minShingles) {
    return undefined;
  }
  return { authors: unit.authors, exact, shingles };
}

function isNearCopy(a: TextPrint, b: TextPrint): boolean {
  if (a.exact === b.exact) return true;
  const { minShingles, minOverlap } =
    MtnConfig.feed.recommendationQuality.pageVariety.nearDuplicate;
  const smaller = a.shingles.size <= b.shingles.size ? a.shingles : b.shingles;
  const larger = smaller === a.shingles ? b.shingles : a.shingles;
  if (smaller.size < minShingles) return false;
  let shared = 0;
  for (const shingle of smaller) if (larger.has(shingle)) shared += 1;
  return shared / smaller.size >= minOverlap;
}

function sharesAuthor(a: ReadonlyMap<string, number>, b: ReadonlyMap<string, number>): boolean {
  for (const author of a.keys()) if (b.has(author)) return true;
  return false;
}

/** The running tally of one page. */
export class PageVariety {
  private readonly authors = new Map<string, number>();
  private readonly stories = new Map<string, number>();
  private readonly topics = new Map<string, number>();
  private readonly prints: TextPrint[] = [];
  private readonly fingerprints = new WeakMap<VarietyUnit, TextPrint | null>();

  // Judging, accepting and reconsidering one unit all compare the same text.
  private fingerprint(unit: VarietyUnit): TextPrint | null {
    const cached = this.fingerprints.get(unit);
    if (cached !== undefined) return cached;
    const value = printOf(unit) ?? null;
    this.fingerprints.set(unit, value);
    return value;
  }

  private readonly sources = new Map<string, number>();
  private readonly maxPerAuthor: number;
  private readonly maxPerSource: number;
  private readonly maxPerTopic: number;

  private readonly maxPerStory: number;

  constructor(limit: number, anonymous = false) {
    const { maxTopicShare, minPerTopic, maxPerStory } =
      MtnConfig.feed.recommendationQuality.pageVariety;
    // On public pages give a new voice priority over a third post by
    // the same account. A narrow supply can still fill the page below.
    const authorCap = MtnConfig.ranking.diversity.maxPerAuthorPerPage;
    this.maxPerAuthor = anonymous ? Math.min(2, authorCap) : authorCap;
    this.maxPerSource = Math.max(3, Math.ceil(limit * 0.6));
    // With no personal preferences, sample more subjects before repeats.
    // These are soft limits. A narrow supply can still fill the whole page.
    const topicCap = Math.max(minPerTopic, Math.floor(limit * maxTopicShare));
    this.maxPerTopic = anonymous ? Math.min(topicCap, Math.ceil(limit * 0.15)) : topicCap;
    this.maxPerStory = anonymous ? Math.min(maxPerStory, Math.ceil(limit * 0.1)) : maxPerStory;
  }

  judge(unit: VarietyUnit): VarietyVerdict {
    if (unit.exempt) return 'accept';
    const print = this.fingerprint(unit);
    if (
      print &&
      this.prints.some(
        (held) => !sharesAuthor(held.authors, print.authors) && isNearCopy(held, print),
      )
    ) {
      return 'duplicate';
    }
    for (const [author, count] of unit.authors) {
      const held = this.authors.get(author) ?? 0;
      // An author's FIRST unit always fits, however long the thread.
      if (held > 0 && held + count > this.maxPerAuthor) return 'author';
    }
    if (unit.story && (this.stories.get(unit.story) ?? 0) >= this.maxPerStory) return 'story';
    if (unit.topic && (this.topics.get(unit.topic) ?? 0) >= this.maxPerTopic) return 'topic';
    if (unit.source && (this.sources.get(unit.source) ?? 0) >= this.maxPerSource) return 'source';
    return 'accept';
  }

  add(unit: VarietyUnit): void {
    for (const [author, count] of unit.authors) {
      this.authors.set(author, (this.authors.get(author) ?? 0) + count);
    }
    if (unit.source) this.sources.set(unit.source, (this.sources.get(unit.source) ?? 0) + 1);
    if (unit.story) this.stories.set(unit.story, (this.stories.get(unit.story) ?? 0) + 1);
    if (unit.topic) this.topics.set(unit.topic, (this.topics.get(unit.topic) ?? 0) + 1);
    const print = this.fingerprint(unit);
    if (print) this.prints.push(print);
  }
}

export interface VariedSelection<T> {
  /** At most `limit` items: those that fit, then deferred ones if the page was short. */
  page: T[];
  /** Copies of something already on the page. Never used as filler. */
  duplicates: T[];
  /** Over a cap and not used as filler. */
  deferred: T[];
  /** Why each held-back item was held back, for metrics. */
  held: Array<Exclude<VarietyVerdict, 'accept'>>;
}

/** Choose a varied page, reconsidering held items only when short. */
export function selectVaried<T>(
  items: readonly T[],
  unitOf: (item: T) => VarietyUnit,
  limit: number,
  anonymous = false,
): VariedSelection<T> {
  const variety = new PageVariety(limit, anonymous);
  const page: T[] = [];
  const duplicates: T[] = [];
  let overflow: { item: T; unit: VarietyUnit }[] = [];
  const held: VariedSelection<T>['held'] = [];
  for (const item of items) {
    if (page.length >= limit) break;
    const unit = unitOf(item);
    const verdict = variety.judge(unit);
    if (verdict === 'accept') {
      variety.add(unit);
      page.push(item);
      continue;
    }
    held.push(verdict);
    if (verdict === 'duplicate') duplicates.push(item);
    else overflow.push({ item, unit });
  }

  // A network cap may hold dozens of distinct authors. Let those back
  // before repeating a topic, story or author. Recheck against the updated
  // page so two held copies cannot both become filler.
  const relax = { accept: 0, source: 1, topic: 2, story: 3, author: 4 };
  for (let level = 1; level <= relax.author && page.length < limit && overflow.length; level++) {
    const deferred: typeof overflow = [];
    for (const candidate of overflow) {
      if (page.length >= limit) {
        deferred.push(candidate);
        continue;
      }
      const { item, unit } = candidate;
      const verdict = variety.judge(unit);
      if (verdict === 'duplicate') duplicates.push(item);
      else if (relax[verdict] > level) deferred.push(candidate);
      else {
        variety.add(unit);
        page.push(item);
      }
    }
    overflow = deferred;
  }
  return { page, duplicates, deferred: overflow.map((entry) => entry.item), held };
}
