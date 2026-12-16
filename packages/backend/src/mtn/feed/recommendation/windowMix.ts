import { createHash } from 'node:crypto';
import { recommendationStory } from './policy';
import { recommendationTopic } from './interests';
import type { CandidatePost } from '../engine/types';

// Coarse provenance only. A permalink describes the transport of a post,
// never the identity of the person behind it.
export function originOf(post: Pick<CandidatePost, 'federation'>) {
  const f = post.federation;
  if (!f) return 'native';
  if (f.activityId?.startsWith('at://') || f.actorUri?.startsWith('did:')) return 'bluesky';
  const url = f.url ?? f.actorUri ?? '';
  if (/^https?:\/\/(?:[\w-]+\.)*bsky\.(?:app|social|brid\.gy)\//i.test(url)) return 'bluesky';
  if (/^https?:\/\/(?:[\w-]+\.)*(?:x|twitter)\.com\//i.test(url)) return 'x';
  return 'federated';
}

/** Space a dominant author evenly if the page has too few alternatives
 * to avoid runs. Keep each author's own chronology and every slice. */
export function spaceSocialPage<T>(
  items: T[],
  author: (item: T) => string | undefined,
  maxConsecutive = 1,
): T[] {
  const counts = new Map<string, number>();
  for (const item of items) {
    const id = author(item);
    if (id) counts.set(id, (counts.get(id) ?? 0) + 1);
  }
  for (const [id, count] of counts) {
    const others = items.length - count;
    if (!others) return items;
    if (count <= maxConsecutive * (others + 1)) continue;
    const prolific = items.filter((item) => author(item) === id);
    const rest = items.filter((item) => author(item) !== id);
    const out: T[] = [];
    for (let i = 0; i <= others; i++) {
      const end = Math.round(((i + 1) * count) / (others + 1));
      out.push(...prolific.slice(out.length - i, end));
      if (i < others) out.push(rest[i]);
    }
    return out;
  }
  return mixWindow(items, (item) => ({ author: author(item) }), items.length, [], maxConsecutive);
}

export interface MixKey {
  author?: string;
  source?: ReturnType<typeof originOf>;
  topic?: string;
  story?: string;
  reply?: boolean;
}

export function mixKey(post: CandidatePost, exempt: boolean): MixKey {
  const story = exempt ? undefined : recommendationStory(post);
  return {
    // The short session history needs equality only, never a snippet of the post.
    story: story ? createHash('sha256').update(story).digest('hex').slice(0, 16) : undefined,
    author: post.oxyUserId ?? undefined,
    source: originOf(post),
    topic: recommendationTopic(post, exempt),
    reply: post.isReply,
  };
}

// Keep a dozen positions so interleaved stories still count when their
// first occurrence has already scrolled beyond the last eight posts.
export const MIX_HISTORY = 12;

/**
 * Stable, bounded lookahead. Prefer a different author, then interrupt a run
 * of one topic, replies or network. Never remove an item or split a thread.
 * A uniform pool preserves rank. Only inspect the prefix that can be emitted.
 */
export function mixWindow<T>(
  items: T[],
  keyOf: (item: T) => MixKey,
  limit: number,
  previous: MixKey[] = [],
  maxConsecutive = 1,
): T[] {
  const out = items.slice();
  const recent = previous.slice(-MIX_HISTORY);
  const keys = new Map<T, MixKey>();
  const key = (item: T) => {
    let v = keys.get(item);
    if (!v) {
      v = keyOf(item);
      keys.set(item, v);
    }
    return v;
  };
  for (let i = 0; i < Math.min(limit, out.length); i++) {
    const topicCounts = new Map<string, number>();
    const authorCounts = new Map<string, number>();
    for (const item of recent) {
      if (item.author) authorCounts.set(item.author, (authorCounts.get(item.author) ?? 0) + 1);
      if (item.topic) topicCounts.set(item.topic, (topicCounts.get(item.topic) ?? 0) + 1);
    }
    const lastFour = recent.slice(-4);
    let best = i;
    let cost = Infinity;
    for (let j = i; j < Math.min(i + 16, out.length); j++) {
      const current = key(out[j]);
      let penalty = 0;
      if (
        current.author &&
        recent.length >= maxConsecutive &&
        recent.slice(-maxConsecutive).every((k) => k.author === current.author)
      )
        penalty += 8;
      if (
        current.topic &&
        (recent.at(-1)?.topic === current.topic ||
          (topicCounts.get(current.topic) ?? 0) >= 3 ||
          lastFour.filter((k) => k.topic === current.topic).length >= 2)
      )
        penalty += 4;
      // A-B-A-B is a run too. Prefer a new voice over a third appearance
      // when mixing recommendations, never in the social author-only path.
      if (current.source && current.author && (authorCounts.get(current.author) ?? 0) >= 2)
        penalty += 3;
      // Spread different accounts covering one event even when their
      // wording and assigned topics differ. Keep the author gap stronger.
      if (current.story && lastFour.some((k) => k.story === current.story)) penalty += 3;
      if (current.reply && recent.at(-1)?.reply) penalty += 2;
      if (current.source && lastFour.filter((k) => k.source === current.source).length >= 3)
        penalty += 1;
      if (penalty < cost) {
        cost = penalty;
        best = j;
      }
      if (!cost) break;
    }
    if (best !== i) {
      const picked = out[best];
      out.copyWithin(i + 1, i, best);
      out[i] = picked;
    }
    recent.push(key(out[i]));
    if (recent.length > MIX_HISTORY) recent.shift();
  }
  return out;
}
