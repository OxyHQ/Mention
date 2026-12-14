import { and, eq, inArray, sql, type SQL } from 'drizzle-orm';
import { MtnConfig } from '@mention/shared-types';
import { posts, postContentVariants as variants } from '../../db/schema';
import { withStatementTimeout } from '../../utils/withStatementTimeout';
import { logger } from '../../utils/logger';
import { discoverySafeSql } from './feedSafety';
import { localizedSubjectIds, type HintUse } from './engine/sources/topicLanguageWindow';
import { inferSubjects, wantsPolitics } from './recommendation/interests';

/** A small, optional supplement to the indexed topic search. Re-read
 * current rows and text, applying the calling surface's eligibility rules.
 * No request to a model and no per-user inventory. */
export async function localizedSubjectPosts(options: {
  languages: string[];
  subjects: string[];
  conditions: SQL[];
  exclude: ReadonlySet<string>;
  cap: number;
  use: HintUse;
  hidden?: ReadonlySet<string>;
}) {
  const { languages, subjects, conditions, exclude, cap, hidden } = options;
  const recovered: (typeof posts.$inferSelect)[] = [];
  if (!subjects.length || !languages.length || !cap) return recovered;
  try {
    const hints = await localizedSubjectIds(
      languages,
      subjects,
      exclude,
      Math.min(36, cap * 3),
      options.use,
    );
    if (!hints.length) return recovered;
    const rows = await withStatementTimeout(150, (tx) =>
      tx
        .select({
          post: posts,
          body: sql<string | null>`left(${variants.body},1200)`,
        })
        .from(posts)
        .leftJoin(variants, and(eq(variants.postId, posts.id), eq(variants.position, 0)))
        .where(
          and(
            inArray(posts.id, hints),
            ...conditions,
            discoverySafeSql(),
            sql`(${posts.classificationScoreSpam} >= ${MtnConfig.feed.discoveryGate.spamRejectThreshold}) is not true`,
          ),
        ),
    );
    const byId = new Map(rows.map((r) => [r.post.id, r]));
    const political = wantsPolitics(subjects);
    for (const id of hints) {
      const row = byId.get(id);
      if (!row) continue;
      const { post, body } = row;
      const current = inferSubjects({
        focused: true,
        title: post.contentTitle,
        body,
        tags: [...(post.hashtags ?? []), ...(post.classificationHashtagsNorm ?? [])],
        topics: post.classificationTopics,
        terms: post.classificationTrendTerms,
        languages: post.classificationLanguages,
      });
      if (!subjects.some((slug) => current.includes(slug))) continue;
      if ((!political && current.includes('politics')) || current.some((t) => hidden?.has(t)))
        continue;
      recovered.push(post);
      if (recovered.length === cap) break;
    }
  } catch (error) {
    logger.debug('[Topics] Keeping indexed matches', { error });
  }
  return recovered;
}
