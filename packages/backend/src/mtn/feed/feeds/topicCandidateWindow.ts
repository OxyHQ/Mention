import { refreshTopicRelations } from '../../../services/topics/topicSuggestions';
import { discoverySafeSql } from '../feedSafety';
import { languageKeysAdmit, readableLanguageKeys } from '../feedLanguage';
import { and, desc, eq, gte } from 'drizzle-orm';
import { MtnConfig } from '@mention/shared-types';
import { postClassificationTopicRefs as refs, engagementRankSql, posts } from '../../../db/schema';
import { LocalTtlCache } from '../../../utils/localTtlCache';
import { withStatementTimeout } from '../../../utils/withStatementTimeout';
import { logger } from '../../../utils/logger';
import { chronoOrderBy } from '../CursorBuilder';

interface Entry {
  id: string;
  score: number;
  author: string | null;
  languages: readonly string[];
  tags: Set<string>;
  registryIds: Set<string>;
}

// Never cache a reader's choices or post bodies. These are only search hints:
// every use has to read the current row and recheck all eligibility predicates.
const cache = new LocalTtlCache<Entry[][]>({
  maxEntries: 2,
  refreshAfterMs: 30_000,
  ttlMs: 60_000,
  negativeTtlMs: 5_000,
});
const WINDOW = 2048;

function loadWindows(older = false): Promise<Entry[][]> {
  return cache.getOrLoad(
    older ? 'older-roots' : 'public-roots',
    async () => {
      const since = new Date(Date.now() - MtnConfig.feed.candidateSources.recencyWindowMs);
      // The global rank index is ordered across all time. Even a small prefix
      // can cost more to fetch than this whole chronological sample. Compute
      // both orders over the same recent public inventory, once per refresh.
      const rows = await withStatementTimeout(older ? 350 : 750, (tx) => {
        const recent = tx
          .select({
            id: posts.id,
            createdAt: posts.createdAt,
            tags: posts.classificationTopics,
            author: posts.oxyUserId,
            original: posts.classificationLanguages,
            translated: posts.translatedLanguages,
            audience: posts.audienceLanguages,
            score: engagementRankSql(posts).as('score'),
          })
          .from(posts)
          .where(
            and(
              eq(posts.visibility, 'public'),
              eq(posts.status, 'published'),
              eq(posts.isReply, false),
              discoverySafeSql(),
              gte(posts.createdAt, since),
            ),
          )
          .orderBy(...chronoOrderBy())
          .limit(older ? 2 * WINDOW : WINDOW)
          .offset(older ? WINDOW : 0)
          .as('recent_roots');
        return tx
          .select({
            id: recent.id,
            tags: recent.tags,
            author: recent.author,
            original: recent.original,
            translated: recent.translated,
            audience: recent.audience,
            score: recent.score,
            name: refs.name,
            topicId: refs.topicId,
          })
          .from(recent)
          .leftJoin(refs, eq(refs.postId, recent.id))
          .orderBy(desc(recent.createdAt), desc(recent.id));
      });
      const entries = new Map<string, Entry>();
      for (const row of rows) {
        let entry = entries.get(row.id);
        if (!entry) {
          entry = {
            id: row.id,
            author: row.author,
            score: row.score,
            languages: readableLanguageKeys({
              classificationLanguages: row.original,
              translatedLanguages: row.translated,
              audienceLanguages: row.audience,
            }),
            tags: new Set(row.tags),
            registryIds: new Set(),
          };
          entries.set(row.id, entry);
        }
        if (row.name) entry.tags.add(row.name);
        if (row.topicId) entry.registryIds.add(row.topicId);
      }
      const recent = [...entries.values()];
      if (!older) refreshTopicRelations(recent);
      // The stable sort breaks equal scores by the existing chronology.
      const ranked = recent.filter((entry) => entry.score > 0).sort((a, b) => b.score - a.score);
      return [recent, ranked];
    },
    (error) => {
      logger.debug('[ForYouCandidates] Topic window unavailable', { error });
      return [];
    },
  );
}

/**
 * Readers share recent inventory and, on demand, a second bounded band
 * for scarce topics or languages. Offsets are hints only. New arrivals can
 * overlap the bands, so deduplicate across both and recheck in SQL.
 */
export async function topicCandidateIds(
  names: string[],
  ids: string[],
  seenIds: string[],
  cap: number,
  languages?: readonly string[],
): Promise<string[]> {
  const pools = await loadWindows();
  const seen = new Set(seenIds);
  const matches = new Set<string>();
  function collect(windows: Entry[][]) {
    for (const pool of windows) {
      let taken = 0;
      for (const entry of pool) {
        if (seen.has(entry.id) || matches.has(entry.id)) continue;
        // Apply readability before spending either quota. SQL still checks
        // current languages, including newly available translations.
        if (languages?.length && !languageKeysAdmit(entry.languages, languages)) continue;
        if (
          names.some((name) => entry.tags.has(name)) ||
          ids.some((id) => entry.registryIds.has(id))
        ) {
          matches.add(entry.id);
          if (++taken >= cap * 2) break;
        }
      }
    }
  }
  collect(pools);
  if (matches.size < Math.min(5, cap) && pools[0]?.length === WINDOW)
    collect(await loadWindows(true));
  return [...matches];
}
