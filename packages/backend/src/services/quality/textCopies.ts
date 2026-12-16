import { MtnConfig } from '@mention/shared-types';
import { countLetters } from './postShape';

// Compare bounded prose with links, tags and mentions already removed.
// Callers choose whether a repeat is deferred or suppressed.
const WORD = /(?:\p{L}\p{M}*)+/gu;

export interface TextFingerprint {
  exact: string;
  shingles: ReadonlySet<string>;
}

export function textFingerprint(prose: string): TextFingerprint | undefined {
  const config = MtnConfig.feed.recommendationQuality.pageVariety.nearDuplicate;
  const words = prose.toLowerCase().match(WORD) ?? [];
  const exact = words.join(' ');
  const proseWords = words.filter((word) => word.length >= 3);
  const shingles = new Set<string>();
  for (let i = 0; i + config.shingleWords <= proseWords.length; i += 1) {
    shingles.add(proseWords.slice(i, i + config.shingleWords).join(' '));
  }
  if (countLetters(exact) < config.minExactLetters && shingles.size < config.minShingles) {
    return undefined;
  }
  return { exact, shingles };
}

export function isNearCopy(a: TextFingerprint, b: TextFingerprint): boolean {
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
