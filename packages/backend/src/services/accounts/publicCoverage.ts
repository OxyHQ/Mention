import { and, eq, gte, sql } from 'drizzle-orm';
import { posts } from '../../db/schema/posts';
import { chronoOrderBy } from '../../mtn/feed/CursorBuilder';
import { discoverySafeSql } from '../../mtn/feed/feedSafety';
import { notARepostSql, notCollapsedCrosspostSql } from '../../utils/feedQueryBuilder';
import { LocalTtlCache } from '../../utils/localTtlCache';
import { withStatementTimeout } from '../../utils/withStatementTimeout';
import { logger } from '../../utils/logger';
import { topicName } from '../topics/topicNames';
import { varietyTopic } from '../moderation/contentClassification/topicHierarchy';
import { isTopicSlug } from '../moderation/contentClassification/taxonomy';

interface Sample {
  author: string;
  when: Date;
  languages: string[] | null;
  topics: string[] | null;
  tags?: string[] | null;
}

type Coverage = { languages: string[]; subjects: string[]; pairs: string[] };
const cache = new LocalTtlCache<Coverage>({ maxEntries: 2048, ttlMs: 120_000 });

function recurring(days: Map<string, Set<number>>) {
  return [...days]
    .filter(([, dates]) => dates.size >= 2)
    .sort((a, b) => b[1].size - a[1].size)
    .map(([v]) => v);
}

// Count a language or subject once per UTC day. A burst, a single post,
// and translations requested by other readers do not establish an author's focus.
export function publicCoverage(rows: Sample[]): Map<string, Coverage> {
  const authors = new Map<string, Record<keyof Coverage, Map<string, Set<number>>>>();
  for (const row of rows) {
    const evidence = authors.get(row.author) ?? {
      languages: new Map(),
      subjects: new Map(),
      pairs: new Map(),
    };
    const day = Math.floor(row.when.getTime() / 86400000);
    function vote(counts: Map<string, Set<number>>, name: string) {
      const dates = counts.get(name) ?? new Set<number>();
      dates.add(day);
      counts.set(name, dates);
    }
    for (const lang of row.languages ?? []) vote(evidence.languages, lang);
    const subject =
      varietyTopic((row.topics ?? []).map(topicName).filter(isTopicSlug)) ??
      ((row.tags?.length ?? 0) <= 4
        ? varietyTopic((row.tags ?? []).map(topicName).filter(isTopicSlug))
        : undefined);
    if (subject) {
      vote(evidence.subjects, subject);
      for (const lang of row.languages ?? []) vote(evidence.pairs, lang + ':' + subject);
    }
    authors.set(row.author, evidence);
  }
  return new Map(
    [...authors].map(([id, a]) => [
      id,
      {
        languages: recurring(a.languages),
        subjects: recurring(a.subjects),
        pairs: recurring(a.pairs),
      },
    ]),
  );
}

/** Only an ordering hint after eligibility. One index walk per uncached
 * author in a single bounded statement. Filter after the raw limit so
 * even a reply-only account costs at most eight public post rows. */
export async function recentCoverage(authorIds: readonly string[]) {
  const result = new Map<string, Coverage>();
  const missing: string[] = [];
  for (const id of new Set(authorIds)) {
    const hit = cache.get(id);
    if (hit) result.set(id, hit);
    else missing.push(id);
  }
  if (!missing.length) return result;
  try {
    const rows = await withStatementTimeout(400, async (tx) => {
      const recent = tx
        .select({
          when: posts.createdAt,
          languages: posts.classificationLanguages,
          topics: posts.classificationTopics,
          tags: posts.hashtags,
          eligible:
            sql<boolean>`${and(eq(posts.isReply, false), notARepostSql(), notCollapsedCrosspostSql(), discoverySafeSql())}`.as(
              'eligible',
            ),
        })
        .from(posts)
        .where(
          and(
            eq(posts.oxyUserId, sql`candidates.author`),
            eq(posts.visibility, 'public'),
            eq(posts.status, 'published'),
            gte(posts.createdAt, new Date(Date.now() - 30 * 86400000)),
          ),
        )
        .orderBy(...chronoOrderBy())
        .limit(8)
        .as('recent');
      return tx
        .select({
          author: sql<string>`candidates.author`,
          when: recent.when,
          languages: recent.languages,
          topics: recent.topics,
          tags: recent.tags,
        })
        .from(sql`unnest(${sql.param(missing)}::text[]) as candidates(author)`)
        .innerJoinLateral(recent, sql`${recent.eligible}`);
    });
    const sampled = publicCoverage(rows);
    for (const id of missing) {
      const evidence = sampled.get(id) ?? { languages: [], subjects: [], pairs: [] };
      cache.set(id, evidence);
      result.set(id, evidence);
    }
  } catch (error) {
    logger.debug('[Coverage] using existing topic and profile evidence', { error });
  }
  return result;
}
