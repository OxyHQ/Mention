import { and, desc, eq, gt, gte, sql } from 'drizzle-orm';
import { MtnConfig } from '@mention/shared-types';
import {
  postClassificationTopicRefs as refs,
  postEngagementRanks as ranks,
  posts,
} from '../../../db/schema';
import { LocalTtlCache } from '../../../utils/localTtlCache';
import { withStatementTimeout } from '../../../utils/withStatementTimeout';
import { logger } from '../../../utils/logger';
import { chronoOrderBy } from '../CursorBuilder';

interface Entry {
  id: string;
  tags: Set<string>;
  registryIds: Set<string>;
}

// Never cache a reader's choices or post bodies. These are only search hints:
// every use has to read the current row and recheck all eligibility predicates.
const cache = new LocalTtlCache<Entry[]>({ maxEntries: 2, ttlMs: 30_000, negativeTtlMs: 5_000 });
const WINDOW = 1536;

function loadWindow(order: 'recent' | 'ranked'): Promise<Entry[]> {
  return cache.getOrLoad(
    order,
    async () => {
      const since = new Date(Date.now() - MtnConfig.feed.candidateSources.recencyWindowMs);
      const rows = await withStatementTimeout(750, (tx) => {
        // The rank index leads with engagement. Filtering by date before
        // LIMIT can walk the entire index when recent reactions are sparse.
        // Bound index work first, then retain recent roots in that prefix.
        const leaders = tx
          .select({
            id: ranks.postId,
            createdAt: ranks.createdAt,
            isReply: ranks.isReply,
            rank: ranks.engagementRank,
          })
          .from(ranks)
          .where(gt(ranks.engagementRank, 0))
          .orderBy(desc(ranks.engagementRank), desc(ranks.createdAt), desc(ranks.postId))
          .limit(WINDOW * 8)
          .as('leaders');
        const ids =
          order === 'ranked'
            ? tx
                .select({ id: leaders.id })
                .from(leaders)
                .where(and(eq(leaders.isReply, false), gte(leaders.createdAt, since)))
                .orderBy(desc(leaders.rank), desc(leaders.createdAt), desc(leaders.id))
                .limit(WINDOW)
            : tx
                .select({ id: posts.id })
                .from(posts)
                .where(
                  and(
                    eq(posts.visibility, 'public'),
                    eq(posts.status, 'published'),
                    eq(posts.isReply, false),
                    gte(posts.createdAt, since),
                  ),
                )
                .orderBy(...chronoOrderBy())
                .limit(WINDOW);
        // WITH ORDINALITY keeps the index order through the topic joins.
        const window = sql`unnest(array(${ids})::text[]) with ordinality as seed(post_id, position)`;
        return tx
          .select({
            id: posts.id,
            tags: posts.classificationTopics,
            name: refs.name,
            topicId: refs.topicId,
          })
          .from(window)
          .innerJoin(posts, sql`${posts.id} = seed.post_id`)
          .leftJoin(refs, eq(refs.postId, posts.id))
          .where(and(eq(posts.status, 'published'), eq(posts.visibility, 'public')))
          .orderBy(sql`seed.position`);
      });
      const entries = new Map<string, Entry>();
      for (const row of rows) {
        let entry = entries.get(row.id);
        if (!entry) {
          entry = { id: row.id, tags: new Set(row.tags), registryIds: new Set() };
          entries.set(row.id, entry);
        }
        if (row.name) entry.tags.add(row.name);
        if (row.topicId) entry.registryIds.add(row.topicId);
      }
      return [...entries.values()];
    },
    (error) => {
      logger.debug('[ForYouCandidates] Topic window unavailable', { order, error });
      return [];
    },
  );
}

/** One bounded pair of lists per process. Concurrent readers share the load. */
export async function topicCandidateIds(
  names: string[],
  ids: string[],
  seenIds: string[],
  cap: number,
): Promise<string[]> {
  const pools = await Promise.all([loadWindow('recent'), loadWindow('ranked')]);
  const seen = new Set(seenIds);
  const matches = new Set<string>();
  for (const pool of pools) {
    let taken = 0;
    for (const entry of pool) {
      if (seen.has(entry.id) || matches.has(entry.id)) continue;
      if (
        names.some((name) => entry.tags.has(name)) ||
        ids.some((id) => entry.registryIds.has(id))
      ) {
        matches.add(entry.id);
        if (++taken >= cap * 2) break;
      }
    }
  }
  return [...matches];
}
