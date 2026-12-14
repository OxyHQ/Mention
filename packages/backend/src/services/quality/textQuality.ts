import { MtnConfig } from '@mention/shared-types';
import { scanTextEntities } from '@mention/shared-types/textEntities';
import { SHAPE_BODY_LIMIT, type PostShape } from './postShape';

export function isDisguisedLink(entity: { kind: string; raw: string }): boolean {
  if (entity.kind !== 'url' || !entity.raw.includes('@')) return false;
  const credentials = /^https?:\/\/([^/?#@\s]+)@/iu.exec(entity.raw)?.[1];
  return !!credentials && credentials.includes('.') && !credentials.includes(':');
}

// An ordering hint only. None of these shapes says whether a claim is true.
// Don't grade a code block, a headline, or a photo by its short caption.
export function textWeight(post: PostShape): number {
  const { body } = post;
  if (
    !body ||
    body.length > SHAPE_BODY_LIMIT ||
    post.structured ||
    post.title?.trim() ||
    post.hasVideo ||
    post.hasImage ||
    body.includes('~~~') ||
    body.includes('```')
  )
    return 1;
  let prose = body;
  if (/https?:\/\/|www\./iu.test(body)) {
    const links = scanTextEntities(body, { kinds: ['url'] });
    if (links.length) {
      // A host disguised as userinfo is different from a normal link or
      // an @ in the path. Don't fetch destinations or strip non-Latin domains.
      if (links.some(isDisguisedLink)) return 0.55;
      let end = 0;
      const parts: string[] = [];
      for (const link of links) {
        parts.push(body.slice(end, link.start));
        end = link.end;
      }
      parts.push(body.slice(end));
      prose = parts.join(' ');
      if (links.length >= 3 && (prose.match(/[\p{L}\p{N}]/gu)?.length ?? 0) < 12) return 0.65;
    }
  }
  if (prose.length < 8) return 1;
  // Stacked marks on several letters are a stronger signal than accents,
  // joining characters, or the choice of alphabet.
  if ((prose.match(/\p{M}{5,}/gu)?.length ?? 0) >= 3) return 0.7;
  const decorations =
    prose.match(/[\p{Extended_Pictographic}\u2500-\u259F\u25A0-\u25FF]/gu)?.length ?? 0;
  if (decorations >= 8 && decorations >= (prose.match(/[\p{L}\p{N}]/gu)?.length ?? 0)) return 0.75;
  if (!/\s/u.test(prose)) return 1;
  const words = prose.toLowerCase().match(/[\p{L}\p{M}\p{N}]+/gu);
  if (!words || words.length < 10) return 1;
  // An 80% majority must occur in the first fifth plus one. Stop
  // early once the remaining words cannot produce a majority.
  const counts = new Map<string, number>();
  const threshold = Math.ceil(words.length * 0.8);
  let largest = 0;
  let remaining = words.length;
  for (const word of words) {
    const count = (counts.get(word) ?? 0) + 1;
    if (count >= threshold) return 0.7;
    largest = Math.max(largest, count);
    remaining -= 1;
    if (largest + remaining < threshold) return 1;
    counts.set(word, count);
  }
  return 1;
}

export interface TextHistory {
  sample: number;
  noisyTexts?: number;
}

/** One noisy original cannot change an author's standing. A clean publishing
 * streak gradually replaces the oldest evidence in the same rolling sample. */
export function textHistoryWeight(history?: TextHistory): number {
  if (
    !history?.noisyTexts ||
    history.sample < MtnConfig.feed.recommendationQuality.imageFarm.minSample
  )
    return 1;
  const share = history.noisyTexts / history.sample;
  return 1 - Math.max(0, share - 0.5) * 0.6;
}

// Repeated attention symbols framing a headline, even when followed by
// real words. Inspect only the opening, before a long body can dilute it.
// Avoid treating a mixed pictogram legend, a flag or a normal caption as spam.
export function hasAttentionFlood(body: string): boolean {
  const opening = body.slice(0, 240);
  if (opening.length < 16 || opening.includes('```') || opening.includes('~~~')) return false;
  const symbols = opening.match(/[🚨🔥💥🛑🔴⚠⛔‼❗📢📣]/gu);
  if (!symbols || symbols.length < 16) return false;
  const counts = new Map<string, number>();
  for (const symbol of symbols) {
    const count = (counts.get(symbol) ?? 0) + 1;
    if (count >= 10) return true;
    counts.set(symbol, count);
  }
  return false;
}

/** Strong noise signals for discovery alone. A picture may be captionless
 * or illustrated with emojis. A flood is different from a short caption.
 * Never record this as an account violation or infer truth from typography.
 */
export function noisyRecommendation(post: PostShape): boolean {
  const text = post.body.trim();
  if (hasAttentionFlood(text)) return true;
  if (
    !text ||
    text.length > SHAPE_BODY_LIMIT ||
    post.structured ||
    post.title?.trim() ||
    text.includes('```') ||
    text.includes('~~~')
  )
    return false;
  if (
    text.includes('@') &&
    text.includes('://') &&
    scanTextEntities(text, { kinds: ['url'] }).some(isDisguisedLink)
  )
    return true;
  if (text.length < 8) return false;
  const decorations = text.match(/[\p{Extended_Pictographic}\u2500-\u259f\u25a0-\u25ff]/gu);
  if (
    decorations &&
    decorations.length >= 8 &&
    new Set(decorations).size <= 3 &&
    !/[\p{L}\p{N}]/u.test(text)
  )
    return true;
  if (!/\s/u.test(text)) return false;
  // Ten or more identical tokens, e.g. automated keyword flooding.
  const words = text.toLowerCase().match(/[\p{L}\p{N}\p{M}]+/gu);
  return !!words && words.length >= 10 && words.every((word) => word === words[0]);
}
