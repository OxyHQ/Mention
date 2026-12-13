import { createCache } from '../../../utils/cache';
import type { CandidatePost } from '../engine/types';

// Only for anonymous first pages. A miss can reduce variety but never changes
// eligibility. Keep at most 20 public ids per tab and base language, without
// having to transfer or hydrate another feed's DTOs.
const pages = createCache({ name: 'PublicFeedOverlap', ttlSeconds: 300 });

function key(tab: string, languages: readonly string[]): string {
  const language = languages[0]?.split('-')[0].toLowerCase();
  return `public-feed-ids:v1:${tab}:${language && /^[a-z]{2,3}$/.test(language) ? language : 'any'}`;
}

export async function publicPageIds(tab: string, languages: readonly string[]): Promise<string[]> {
  const previous =
    tab === 'explore' ? ['for_you', 'trending'] : tab === 'trending' ? ['for_you'] : [];
  if (!previous.length) return [];
  const lists = await pages.getMany<string[]>(previous.map((name) => key(name, languages)));
  return lists.flatMap((ids) => (Array.isArray(ids) ? ids : []));
}

export async function rememberPublicPage(
  tab: string,
  languages: readonly string[],
  posts: readonly { id: string }[],
): Promise<void> {
  if ((tab === 'for_you' || tab === 'trending') && posts.length >= 10)
    await pages.set(
      key(tab, languages),
      posts.slice(0, 20).map((post) => post.id),
    );
}

/**
 * Keep the leading fifth even when a story warrants a place on both tabs.
 * Promote alternatives from at most two more pages of screened candidates.
 * Stable within each group. Deferred posts keep their score and stay pending.
 */
export function deferOverlap(
  posts: CandidatePost[],
  ids: readonly string[],
  limit: number,
): CandidatePost[] {
  if (!ids.length || posts.length <= limit) return posts;
  const seen = new Set(ids);
  const keep = Math.ceil(limit / 5);
  const window = posts.slice(keep, limit * 3);
  return [
    ...posts.slice(0, keep),
    ...window.filter((post) => !seen.has(post.id)),
    ...window.filter((post) => seen.has(post.id)),
    ...posts.slice(limit * 3),
  ];
}
