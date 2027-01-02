/**
 * The latest posts a list frame shows: a hashtag's, one account's, or explore's.
 *
 * Only posts whose own page is indexed (`indexablePost`, then `isAdultRecord`,
 * the author's `storedAccount` and their Ethos) are listed, so a list never carries the
 * words of a sensitive or adult post or account, or of an author who keeps
 * search engines out. Like the sitemaps and the post cards, this reads nothing
 * viewer-relative: the page is publicly cached.
 */
import { and, eq, sql } from 'drizzle-orm';
import { getDb } from '../../db/postgres';
import { posts } from '../../db/schema/posts';
import { userSettings } from '../../db/schema/userProfile';
import { CHRONO_DESC, loadPostRecords } from '../../db/posts/postRepository';
import { logger } from '../../utils/logger';
import { negativeEthosAmong } from '../accounts/ethosStanding';
import { getOrLoadPostRecords } from '../posts/postDetailCache';
import { postHydrationService } from '../posts/PostHydrationService';
import type { PostRecord } from '../../db/posts/postRecord';
import { isAdultHashtag } from '../moderation/contentClassification/adultLexicon';
import { isAdultAccount, isAdultRecord, isFederatedPost, isThinRecord } from './indexability';
import { type PrerenderListPost, prerenderListPost } from './prerender';
import { drawPostRender } from './postRenderBudget';
import { loadOriginReplies } from './postSearchText';
import { storedAccount } from './recentPostSample';
import { indexablePost } from './seoSitemap';
import { getShellCached, hasShellCached } from './webShellOgCache';

/** The posts a list shows. */
const LIST_LIMIT = 20;
/** Read beyond that, for the adult ones only their words give away. */
const LIST_SPARE = 20;
/** Explore reads further: most remote posts are too thin to link. */
const EXPLORE_SPARE = 200;
/** The other hashtags a hashtag page links. */
const RELATED_TAG_LIMIT = 10;

export interface PostList {
  posts: PrerenderListPost[];
  /** The other hashtags those posts carry, the most used first. */
  related: string[];
}

const EMPTY: PostList = { posts: [], related: [] };

interface ListOptions {
  /** The hashtag the list is of, left out of `related`. */
  tag?: string;
  /** Only posts whose own page is indexed: thin remote ones out too. */
  indexedOnly?: boolean;
}

/**
 * The first {@link LIST_LIMIT} of these whose author is not an adult account and
 * whose Ethos is not below zero: such an author's post pages are `noindex`
 * (`postPageAuthorPolicy.ts`), and a list holds only posts whose own page is
 * indexed. One Ethos read covers the whole list; a remote author has none.
 */
async function byListedAuthors(records: PostRecord[]): Promise<PostRecord[]> {
  const negative = await negativeEthosAmong(
    records.flatMap((record) =>
      record.oxyUserId && !isFederatedPost(record) ? [String(record.oxyUserId)] : [],
    ),
  );
  const shown: PostRecord[] = [];
  for (let start = 0; start < records.length && shown.length < LIST_LIMIT; start += LIST_LIMIT) {
    const batch = records.slice(start, start + LIST_LIMIT);
    const adult = await Promise.all(
      batch.map(async (record) =>
        record.oxyUserId ? (await storedAccount(String(record.oxyUserId))).adult : false,
      ),
    );
    shown.push(
      ...batch.filter(
        (record, index) =>
          !adult[index] && !(record.oxyUserId && negative.has(String(record.oxyUserId))),
      ),
    );
  }
  return shown.slice(0, LIST_LIMIT);
}

async function loadList(
  where: ReturnType<typeof sql>,
  { tag, indexedOnly }: ListOptions = {},
): Promise<PostList> {
  const rows = await getDb()
    .select({ id: posts.id })
    .from(posts)
    .leftJoin(userSettings, eq(userSettings.oxyUserId, posts.oxyUserId))
    .where(and(indexablePost(), where))
    .orderBy(...CHRONO_DESC)
    .limit(LIST_LIMIT + (indexedOnly ? EXPLORE_SPARE : LIST_SPARE));
  const ids = rows.map((row) => row.id);
  const records = await getOrLoadPostRecords(ids, (missing) => loadPostRecords(missing));
  const byId = new Map(records.map((record) => [String(record.id), record]));
  // What the origin counted is read only for the posts that look thin without it.
  const looksThin = ids.filter((id) => {
    const record = byId.get(id);
    return record && isThinRecord(record);
  });
  const originReplies = await loadOriginReplies(looksThin);
  const thin = (record: PostRecord) => isThinRecord(record, originReplies.get(String(record.id)));
  const shown = await byListedAuthors(
    ids.flatMap((id) => {
      const record = byId.get(id);
      return record && !isAdultRecord(record) && !(indexedOnly && thin(record)) ? [record] : [];
    }),
  );
  if (!shown.length) return EMPTY;
  const unindexed = new Set(shown.filter(thin).map((record) => String(record.id)));
  const hydrated = await postHydrationService.hydratePosts(shown, {
    maxDepth: 0,
    tipEligibility: false,
  });
  const uses = new Map<string, number>();
  for (const record of shown) {
    for (const other of record.hashtags ?? []) {
      if (other !== tag && !isAdultHashtag(other)) uses.set(other, (uses.get(other) ?? 0) + 1);
    }
  }
  return {
    posts: hydrated.flatMap((post) => {
      // The one thing the rows do not hold: the name the author goes by.
      const item =
        post && !isAdultAccount({ name: post.user.name?.displayName })
          ? prerenderListPost(post)
          : null;
      if (item && unindexed.has(String(post.id))) item.indexed = false;
      return item ? [item] : [];
    }),
    related: tag
      ? [...uses]
          .sort(([, a], [, b]) => b - a)
          .slice(0, RELATED_TAG_LIMIT)
          .map(([other]) => other)
      : [],
  };
}

/**
 * A list, cached with the page's other reads. A cold one asks Oxy for its
 * authors, so it takes a token from the post pages' budget first; refused, or
 * failing, the page is served without its list.
 */
async function cachedList(
  key: string,
  load: () => Promise<PostList>,
  options: { verifiedCrawler?: boolean },
): Promise<PostList> {
  const cacheKey = `post-list:v5:${key}`;
  if (!(await hasShellCached(cacheKey)) && !(await drawPostRender(Date.now(), options))) {
    return EMPTY;
  }
  const list = await getShellCached(cacheKey, async () => {
    try {
      return await load();
    } catch (error) {
      logger.warn('[webShell] Post list failed', {
        key,
        reason: error instanceof Error ? error.message : 'unknown',
      });
      throw error;
    }
  });
  return list ?? EMPTY;
}

/** The latest posts about a (normalized) hashtag. */
export function hashtagPostList(
  tag: string,
  options: { verifiedCrawler?: boolean } = {},
): Promise<PostList> {
  return cachedList(
    `hashtag:${tag}`,
    () => loadList(sql`${posts.hashtags} @> array[${tag}]::text[]`, { tag }),
    options,
  );
}

/** The newest indexed posts on Mention, replies left out. */
export function explorePostList(options: { verifiedCrawler?: boolean } = {}): Promise<PostList> {
  return cachedList(
    'explore',
    () => loadList(sql`${posts.isReply} = false`, { indexedOnly: true }),
    options,
  );
}

/** An account's latest posts, replies left out. */
export function accountPostList(
  oxyUserId: string,
  options: { verifiedCrawler?: boolean } = {},
): Promise<PostList> {
  return cachedList(
    `account:${oxyUserId}`,
    () => loadList(sql`${posts.oxyUserId} = ${oxyUserId} and ${posts.isReply} = false`),
    options,
  );
}
