/**
 * What Mention's own rows say about a hashtag or an account: its newest posts,
 * read the way the sitemap walk samples them (`seoSitemap.ts`), flagged ones and
 * all, and for a remote account what its actor rows say.
 */
import { and, eq, isNull, sql, type SQL } from 'drizzle-orm';
import { qualified } from '@oxy.so/db';
import { getDb } from '../../db/postgres';
import { CHRONO_DESC } from '../../db/posts/postRepository';
import { federatedActorFields, federatedActors } from '../../db/schema/federation';
import { posts } from '../../db/schema/posts';
import { createCache } from '../../utils/cache';
import {
  RECENT_POST_SAMPLE,
  isAdultAccount,
  isAdultAccountShare,
  isAdultHashtagShare,
  isAdultPost,
  searchPostOfRow,
} from './indexability';
import { postWordColumns } from './postSearchText';

/**
 * A crawled post page asks about every author it shows, so the answer is held a
 * while. It only decides indexing: how long a newly adult account stays indexed.
 */
const ACCOUNT_TTL_SECONDS = 10 * 60;
const accountCache = createCache({
  name: 'seoStoredAccountCache',
  ttlSeconds: ACCOUNT_TTL_SECONDS,
});

/** How many of the newest posts were read, and how many of those are adult. */
interface RecentPosts {
  adult: number;
  sampled: number;
}

async function recentPosts(where: SQL): Promise<RecentPosts> {
  const rows = await getDb()
    .select({
      id: posts.id,
      hashtags: posts.hashtags,
      classificationSensitive: posts.classificationSensitive,
      metadataIsSensitive: posts.metadataIsSensitive,
      federationSensitive: posts.federationSensitive,
      federationSpoilerText: posts.federationSpoilerText,
      contentTitle: posts.contentTitle,
      contentArticleTitle: posts.contentArticleTitle,
      ...postWordColumns(),
    })
    .from(posts)
    .where(
      and(
        eq(posts.visibility, 'public'),
        eq(posts.status, 'published'),
        isNull(posts.repostOf),
        where,
      ),
    )
    .orderBy(...CHRONO_DESC)
    .limit(RECENT_POST_SAMPLE);
  const adult = rows.filter((row) => isAdultPost(searchPostOfRow(row, row)));
  return { adult: adult.length, sampled: rows.length };
}

/** For a (normalized) hashtag. */
export async function hashtagIsMostlyAdult(tag: string): Promise<boolean> {
  const { adult, sampled } = await recentPosts(sql`${posts.hashtags} @> array[${tag}]::text[]`);
  return isAdultHashtagShare(adult, sampled);
}

/** What a remote account's actor rows say: whether any is adult, and the bio any of them has. */
async function actorFacts(oxyUserId: string): Promise<{ adult: boolean; bio: string }> {
  const rows = await getDb()
    .select({
      username: federatedActors.username,
      handle: federatedActors.networkAcct,
      bio: federatedActors.summary,
      fields: sql<string | null>`(select string_agg(${qualified(federatedActorFields.value)}, ' ')
        from ${federatedActorFields}
        where ${qualified(federatedActorFields.actorId)} = ${qualified(federatedActors.id)})`,
    })
    .from(federatedActors)
    .where(eq(federatedActors.oxyUserId, oxyUserId));
  return {
    adult: rows.some((row) =>
      isAdultAccount({ bio: row.bio, links: [row.fields], handles: [row.handle, row.username] }),
    ),
    bio: rows.map((row) => row.bio?.trim() ?? '').find(Boolean) ?? '',
  };
}

export interface StoredAccount {
  /** How many of its newest posts there are, up to the sample's size. */
  posts: number;
  /** Adult by its actor rows or by what it posted lately. */
  adult: boolean;
  /**
   * The bio its actor rows hold, the one the profile sitemap judges thinness by.
   * The page counts it beside Oxy's own, so a page the sitemap lists is never
   * the one `noindex` for having no bio.
   */
  bio: string;
}

async function readStoredAccount(oxyUserId: string): Promise<StoredAccount> {
  const [actor, recent] = await Promise.all([
    actorFacts(oxyUserId),
    recentPosts(eq(posts.oxyUserId, oxyUserId)),
  ]);
  return {
    posts: recent.sampled,
    adult: actor.adult || isAdultAccountShare(recent.adult, recent.sampled),
    bio: actor.bio,
  };
}

/** What Mention's rows say about an account. A failed read is not cached. */
export function storedAccount(oxyUserId: string): Promise<StoredAccount> {
  return accountCache.getOrCompute(`seo:account:v2:${oxyUserId}`, () =>
    readStoredAccount(oxyUserId),
  );
}
