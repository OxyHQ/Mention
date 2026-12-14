import { and, eq, sql } from 'drizzle-orm';
import {
  posts,
  postContentVariants as variants,
  postClassificationTopicRefs as refs,
} from '../../../../db/schema';
import { notARepostSql, notCollapsedCrosspostSql } from '../../../../utils/feedQueryBuilder';
import { LocalTtlCache } from '../../../../utils/localTtlCache';
import { withStatementTimeout, isStatementTimeout } from '../../../../utils/withStatementTimeout';
import { logger } from '../../../../utils/logger';
import { isTopicSlug } from '../../../../services/moderation/contentClassification/taxonomy';
import { chronoOrderBy } from '../../CursorBuilder';
import { readableInLanguagesSql } from '../../feedLanguage';
import { discoverySafeSql } from '../../feedSafety';
import { inferSubjects } from '../../recommendation/interests';
import type { ChronoAnchor } from '../../../../utils/chronoCursor';

// Many old imports have a language but no subject, or an incomplete one.
// Read a bounded chronological prefix in the reader's languages once for
// all categories, before scanning large gaps in the global timeline.
// Only public ids and the raw boundary survive the load.
interface Window {
  ids: Map<string, string[]>;
  through?: ChronoAnchor;
}
const size = 512;
const windows = new LocalTtlCache<Window | null>({
  maxEntries: 12,
  ttlMs: 60000,
  negativeTtlMs: 15000,
});

export async function topicLanguageWindow(languages: string[]) {
  return windows.getOrLoad(
    JSON.stringify([...languages].sort()),
    async () => {
      const rows = await withStatementTimeout(1100, (tx) => {
        const recent = tx
          .select({
            id: posts.id,
            createdAt: posts.createdAt,
            title: posts.contentTitle,
            tags: posts.hashtags,
            normalized: posts.classificationHashtagsNorm,
            topics: posts.classificationTopics,
            terms: posts.classificationTrendTerms,
            languages: posts.classificationLanguages,
          })
          .from(posts)
          .where(
            and(
              eq(posts.status, 'published'),
              eq(posts.visibility, 'public'),
              // Keep original posts, so a wave of boosts cannot spend the whole window.
              notARepostSql(),
              readableInLanguagesSql(languages),
              notCollapsedCrosspostSql(),
              discoverySafeSql(),
            ),
          )
          .orderBy(...chronoOrderBy())
          .limit(size)
          .as('readable_posts');
        return tx
          .select({
            id: recent.id,
            createdAt: recent.createdAt,
            title: recent.title,
            tags: recent.tags,
            normalized: recent.normalized,
            topics: recent.topics,
            terms: recent.terms,
            languages: recent.languages,
            body: sql<string | null>`left(${variants.body},1200)`,
            names: sql<
              string[]
            >`array(select ${refs.name} from ${refs} where ${refs.postId} = ${recent.id})`,
          })
          .from(recent)
          .leftJoin(variants, and(eq(variants.postId, recent.id), eq(variants.position, 0)))
          .orderBy(sql`${recent.createdAt} desc nulls last`, sql`${recent.id} desc nulls last`);
      });
      const ids = new Map<string, string[]>();
      for (const row of rows) {
        const subjects = inferSubjects({
          ...row,
          tags: [...(row.tags ?? []), ...(row.normalized ?? [])],
          topics: [...(row.topics ?? []), ...row.names],
        });
        for (const subject of subjects) {
          if (!isTopicSlug(subject)) continue;
          const matches = ids.get(subject) ?? [];
          matches.push(row.id);
          ids.set(subject, matches);
        }
      }
      const last = rows.length === size ? rows.at(-1) : undefined;
      return { ids, through: last ? { id: last.id, createdAt: last.createdAt } : undefined };
    },
    (error) => {
      if (!isStatementTimeout(error)) logger.warn('[Topic] language window unavailable', { error });
      return null;
    },
  );
}
