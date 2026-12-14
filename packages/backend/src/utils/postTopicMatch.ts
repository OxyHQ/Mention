import { topicCoverage } from '../services/moderation/contentClassification/topicHierarchy';
import { qualified } from '@oxy.so/db';
import { arrayOverlaps, inArray, or, sql, type SQL } from 'drizzle-orm';
import { alias, type AnyPgColumn } from 'drizzle-orm/pg-core';
import { getDb } from '../db/postgres';
import { postClassificationTopicRefs, posts } from '../db/schema';

/**
 * The one normalization rule, extracted so every caller agrees on it.
 *
 * This is the part most likely to drift — it is a single `toLowerCase()` that
 * looks too trivial to share, and a topic page that silently returns nothing
 * because one side lowercased and the other did not is precisely the failure
 * this module was created to end.
 */
export function normalizeTopicSlug(slug: string): string {
  return slug.toLowerCase();
}

/**
 * Canonical "posts associated with a topic slug" match clause.
 *
 * A post is associated with a topic through EITHER form of the ONE canonical
 * topic list:
 *   - the registry-linked `post_classification_topic_refs` rows (Stage-B AI
 *     enrichment) — each carries a lowercase slug `name`, and
 *   - the slug-only `posts.classification_topics` array (Stage-A rule baseline).
 *
 * `TrendingService.aggregateTopics` counts a topic from those SAME two sources
 * (it reads the refs when present and falls back to the slug array, grouping by
 * the slug `name`). Every topic-scoped post query therefore matches BOTH via
 * this one helper, so the topic FEED and the TRENDING aggregation always range
 * over an identical post set — a topic that trends can never render an empty
 * feed, and the two match rules can never drift onto different fields again
 * (which was the original "trends but no posts" bug).
 *
 * Each branch can use its own index before the caller orders or paginates posts.
 * A correlated EXISTS OR array predicate can instead walk the whole chronological
 * index when a topic is rare or absent. The IN predicate handles a post carrying
 * both forms. UNION ALL lets a bounded probe stop without a global sort.
 */
export function topicSlugSql(slug: string): SQL {
  return inArray(posts.id, topicPostIds(slug));
}

export function topicPostIds(slug: string) {
  const names = topicCoverage(normalizeTopicSlug(slug));
  const topicPosts = alias(posts, 'topic_match_posts');
  return getDb()
    .select({ id: postClassificationTopicRefs.postId })
    .from(postClassificationTopicRefs)
    .where(inArray(postClassificationTopicRefs.name, names))
    .unionAll(
      getDb()
        .select({ id: topicPosts.id })
        .from(topicPosts)
        .where(arrayOverlaps(topicPosts.classificationTopics, names)),
    );
}

/**
 * Same membership for an already bounded set of posts. Probe the unique
 * (post_id, name) index per candidate. A hashed EXISTS or a union here can
 * read the topic's entire history before considering the first recent post.
 */
export function topicInWindowSql(
  slug: string,
  id: AnyPgColumn<{ data: string }>,
  topics: AnyPgColumn<{ data: string[] }>,
): SQL {
  const names = topicCoverage(normalizeTopicSlug(slug));
  const refs = postClassificationTopicRefs;
  return or(
    arrayOverlaps(topics, names),
    sql`(select true from ${refs} where ${refs.postId} = ${qualified(id)} and ${inArray(refs.name, names)} limit 1)`,
  ) as SQL;
}
