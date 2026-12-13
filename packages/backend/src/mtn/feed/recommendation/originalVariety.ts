import type { CandidatePost } from '../engine/types';

export function originalId(post: CandidatePost): string {
  return post.quoteOf ?? post.boostOf ?? post.id;
}

/**
 * Prefer the first reaction to each original before serving second reactions,
 * and so on. The last page counts as one appearance. Keep rank order within
 * each round and never postpone authors the reader chose. All slices remain
 * eligible for the usual author and discovery limits, even on a thin feed.
 */
export function orderByOriginal<T>(
  slices: readonly T[],
  anchorOf: (slice: T) => CandidatePost | undefined,
  chosen: (post: CandidatePost) => boolean,
  previous: readonly string[] = [],
): T[] {
  const counts = new Map(previous.map((id) => [id, 1]));
  const rounds: T[][] = [];
  for (const slice of slices) {
    const post = anchorOf(slice);
    let round = 0;
    if (post) {
      const id = originalId(post);
      const count = counts.get(id) ?? 0;
      if (count && !chosen(post)) round = count;
      counts.set(id, count + 1);
    }
    (rounds[round] ??= []).push(slice);
  }
  return rounds.flat();
}
