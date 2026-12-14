import { refreshTopicRelations } from '../../../../services/topics/topicSuggestions';
import { and, desc, eq, gte, lt, sql } from 'drizzle-orm';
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
import { readableInLanguagesSql } from '../../feedLanguage';
import { discoverySafeSql } from '../../feedSafety';
import { inferSubjects } from '../../recommendation/interests';
import { chronoKeyset, type ChronoAnchor } from '../../../../utils/chronoCursor';

// Many old imports have a language but no subject, or an incomplete one.
// Read a bounded chronological prefix in the reader's languages once for
// all categories, before scanning large gaps in the global timeline.
// Only public ids and the raw boundary survive the load.
interface Window {
  ids: Map<string, string[]>;
  through?: ChronoAnchor;
}
const size = 512;
const cacheOptions = {
  maxEntries: 12,
  ttlMs: 60000,
  negativeTtlMs: 15000,
};
// Deep cursors should never evict a popular language's first page.
const windows = new LocalTtlCache<Window | null>(cacheOptions);
const tails = new LocalTtlCache<Window | null>(cacheOptions);

// The originals-only index is on created_at ASC. Walk it backwards,
// including ties at the lower edge and excluding them from the next
// range. The edge probe only needs that one indexed timestamp. Without
// an edge a scarce language can require scanning the entire post table.
const bandSize = 4096;
function readBand(
  languages: string[],
  before: Date | undefined,
  remaining: number,
  after?: ChronoAnchor,
) {
  return withStatementTimeout(850, async (tx) => {
    const scope = and(
      eq(posts.status, 'published'),
      eq(posts.visibility, 'public'),
      notARepostSql(),
      // A page may end midway through a timestamp. Later whole bands
      // already consumed all ties at their edge.
      before ? lt(posts.createdAt, before) : after && chronoKeyset(posts, after),
    );
    const [edge] = await tx
      .select({ createdAt: posts.createdAt })
      .from(posts)
      .where(scope)
      .orderBy(desc(posts.createdAt))
      .offset(bandSize - 1)
      .limit(1);
    const recent = tx
      .select({
        id: posts.id,
        author: posts.oxyUserId,
        reply: posts.isReply,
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
          scope,
          edge && gte(posts.createdAt, edge.createdAt),
          readableInLanguagesSql(languages),
          notCollapsedCrosspostSql(),
          discoverySafeSql(),
        ),
      )
      .orderBy(desc(posts.createdAt), desc(posts.id))
      .limit(remaining)
      .as('readable_posts');
    const rows = await tx
      .select({
        id: recent.id,
        author: recent.author,
        reply: recent.reply,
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
    return { rows, before: edge?.createdAt };
  });
}

async function topicLanguageWindow(languages: string[], after?: ChronoAnchor) {
  return (after ? tails : windows).getOrLoad(
    JSON.stringify([[...languages].sort(), after?.createdAt.getTime(), after?.id]),
    async () => {
      const ids = new Map<string, string[]>();
      // Reuse the public originals already read for this language. Never
      // attribute a mixed-language window or a translation to one locale.
      const evidence: { author: string | null; tags: Set<string> }[] = [];
      const language = !after && languages.length === 1 ? languages[0] : undefined;
      const started = performance.now();
      let before: Date | undefined;
      let through: ChronoAnchor | undefined;
      let remaining = size;
      // Preserve the last completed prefix even if a colder range times out.
      // Keep each range in its own short transaction so it can be rolled back.
      for (let step = 0; step < 24; step++) {
        const batch = await readBand(languages, before, remaining, after).catch((error) => {
          if (!through || !isStatementTimeout(error)) throw error;
          return null;
        });
        if (!batch) break;
        const { rows } = batch;
        for (const row of rows) {
          const subjects = inferSubjects({
            ...row,
            focused: true,
            tags: [...(row.tags ?? []), ...(row.normalized ?? [])],
            topics: [...(row.topics ?? []), ...row.names],
          });
          if (language && !row.reply && row.languages?.includes(language) && subjects.length) {
            evidence.push({ author: row.author, tags: new Set(subjects) });
          }
          for (const subject of subjects) {
            if (!isTopicSlug(subject)) continue;
            const matches = ids.get(subject) ?? [];
            matches.push(row.id);
            ids.set(subject, matches);
          }
        }

        const last = rows.at(-1);
        if (last) through = { id: last.id, createdAt: last.createdAt };
        remaining -= rows.length;
        if (!remaining) break;
        before = batch.before;
        if (!before) {
          through = undefined;
          break;
        }
        if (performance.now() - started >= 1400) break;
      }
      if (language && evidence.length) refreshTopicRelations(evidence, language);
      if (before && !through) return null;
      return { ids, through };
    },
    (error) => {
      if (!isStatementTimeout(error)) logger.warn('[Topic] language window unavailable', { error });
      return null;
    },
  );
}

// Sparse subjects can lie beyond the first language window. Probe one
// additional shared range only when needed. A hit in another category
// does not advance this reader's cursor. A failed tail leaves the first
// range and its continuation intact.
export async function topicLanguageMatches(
  languages: string[],
  subject: string,
  cap: number,
  after?: ChronoAnchor,
) {
  const first = await topicLanguageWindow(languages, after);
  if (!first) return null;
  const ids = first.ids.get(subject) ?? [];
  if (first.through && ids.length < Math.min(cap, 3)) {
    const older = await topicLanguageWindow(languages, first.through);
    if (older) return { ids: [...ids, ...(older.ids.get(subject) ?? [])], through: older.through };
  }
  return { ids, through: first.through };
}
