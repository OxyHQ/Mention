import { useCallback, useEffect, useMemo, useRef } from 'react';
import {
  infiniteQueryOptions,
  type QueryClient,
  useInfiniteQuery,
  useQueryClient,
} from '@tanstack/react-query';
import type { FeedType } from '@mention/shared-types';
import { createLogger } from '@oxy.so/core/logger';
import { nextUnvisitedCursor } from '@oxy.so/utils/paging';
import { requestFeedPage, takeBootFeedRead } from '@/services/feedPageRead';
import { usePostsStore } from '@/stores/postsStore';
import { actorWriter } from '@/lib/actorCache';
import { precacheActorsFromPosts } from '@/lib/precacheActorsFromPosts';
import { viewerQueryKeys } from '@/lib/viewerQueryKeys';
import {
  foldFeedPages,
  hasUnresolvedAuthor,
  type FeedPage,
  type FeedPageParam,
  type FeedQueryData,
} from '@/stores/feedQueryCache';
import { isFeedReadStale, type FeedReadIdentity } from '@/stores/feedStaleness';
import {
  classifyFeedFailure,
  type FeedFailureKind,
  isFeedCursorExpired,
  logFeedFailure,
} from '@/utils/feedRetry';
import { feedThreadParentId, mergeFeedPageContent, type FeedFilters } from '@/utils/feedUtils';
import { useBoundedReread } from './useBoundedReread';
import { useDeepCompareMemo } from './useDeepCompare';
import type { UseFeedStateReturn } from './useFeedState';
import { useReloadOnFeedRuleChange } from './useReloadOnFeedRuleChange';
import { useFeedRankingStaleness } from './useFeedRankingStaleness';
import { isDbAvailable } from '@/db';
import { resolveUseMemoryFeed } from '@/utils/feedMemoryMode';

const logger = createLogger('useFeedQuery');

// Federated outbox-sync polling: when a profile feed responds with `pending`
// (its ActivityPub outbox is still syncing in the background), we refetch a few
// times until posts arrive, then stop. The delays back off (1s → 2.5s → 5s) so
// the first retry lands quickly when the sync is nearly done while later retries
// space out instead of hammering a still-syncing outbox. The number of entries
// is the (bounded) poll budget, so we never poll indefinitely.
export const FED_PENDING_POLL_DELAYS_MS = [1000, 2500, 5000] as const;

/**
 * Reads of page 1 again while it shows an author Oxy could not resolve — the
 * "Unknown user" placeholder an Oxy outage leaves on every author it hydrated.
 * The feed is otherwise kept for the session, so without these the placeholder
 * stayed until a manual refresh. Bounded (a deleted or restricted author stays
 * a placeholder for good) and spaced out, since what failed was Oxy.
 */
export const UNRESOLVED_AUTHOR_REREAD_DELAYS_MS = [15_000, 60_000, 300_000] as const;

/** Backoff per reason a feed's first page is read again. */
export const REREAD_DELAYS_MS = {
  pending: FED_PENDING_POLL_DELAYS_MS,
  'unresolved-author': UNRESOLVED_AUTHOR_REREAD_DELAYS_MS,
} as const;

export function logRereadExhausted(reason: string): void {
  logger.debug('Feed reread budget exhausted', { reason });
}

/**
 * Read one page of a feed, exactly as the feed's earlier local-state reader did:
 * a thread's replies narrowed to that thread, the page normalised, and its posts
 * and actors seeded into the entity caches every row overlays.
 */
async function readFeedPage(
  feed: FeedReadIdentity,
  cursor: FeedPageParam,
  signal: AbortSignal,
): Promise<FeedPage> {
  // No retry wrapper here: `feedService` owns the one policy (see
  // `utils/feedRetry`), so this read has already exhausted its attempts by
  // the time it rejects — and the query stays fetching for all of them, which
  // is why a blip never flashes an error screen. The home feed's first page
  // may already have been read while the app booted, for this same viewer.
  // Not awaited when there is none: the read must leave in this same tick, while
  // the feed is still rendering.
  // Bound to the account asking, before the request leaves.
  const actors = actorWriter();
  const bootRead = takeBootFeedRead(feed, cursor);
  const response = (bootRead && (await bootRead)) ?? (await requestFeedPage(feed, cursor, signal));

  // When scoped to a thread, narrow the results to the posts that answer it.
  const parentId = feedThreadParentId(feed.filters);
  // The replies endpoint owns membership: it also includes replies to the
  // author's continuation spine and bounded nested previews.
  const items =
    parentId && feed.type !== 'replies'
      ? (response.items ?? []).filter((item) => String(item.parentPostId) === parentId)
      : (response.items ?? []);
  const content = mergeFeedPageContent(undefined, {
    items,
    slices: response.slices,
    interstitials: response.interstitials,
  });

  // Prime the actor cache so avatars/names render on web (no
  // SQLite) — this is the web feed's only actor source — and seed the shared
  // post cache, so a row overlays the canonical post by id and the post-detail
  // screen renders instantly from `getPostFromDb(id)`. The query keeps its
  // own ordering; this only upserts the post objects.
  precacheActorsFromPosts(content.items, actors);
  usePostsStore.getState().cachePosts(content.items);

  return {
    ...content,
    hasMore: Boolean(response.hasMore),
    nextCursor: response.nextCursor,
    pending: Boolean(feed.userId) && response.pending === true && content.items.length === 0,
  };
}

function feedQueryOptions(feed: FeedReadIdentity) {
  return infiniteQueryOptions({
    queryKey: viewerQueryKeys.feed(feed.viewerId, feed.type, feed.userId, feed.filters),
    queryFn: async ({ pageParam, signal, client, queryKey }): Promise<FeedPage> => {
      try {
        const page = await readFeedPage(feed, pageParam, signal);
        // A still-syncing outbox answering empty is not the profile
        // emptying: a first page already on screen stays, flagged
        // pending, until the outbox catches up.
        if (page.pending && pageParam === undefined) {
          const shown = client.getQueryData<FeedQueryData>(queryKey)?.pages[0];
          if (shown && shown.items.length > 0) return { ...shown, pending: true };
        }
        return page;
      } catch (error) {
        // A superseded read is not a failure; anything else is one the
        // feed service has already retried, so it is a warn with a
        // bounded context (`logFeedFailure`), never a red console entry.
        if (!signal.aborted && !(pageParam !== undefined && isFeedCursorExpired(error))) {
          logFeedFailure(
            logger,
            pageParam === undefined ? 'Feed load failed' : 'Feed pagination failed',
            classifyFeedFailure(error),
            { feedType: feed.type },
          );
        }
        throw error;
      }
    },
    initialPageParam: undefined as FeedPageParam,
    // A cursor already visited would repeat pages indefinitely.
    getNextPageParam: (lastPage, _pages, _lastPageParam, pageParams) =>
      lastPage.hasMore ? nextUnvisitedCursor(lastPage.nextCursor, pageParams) : undefined,
    // Staleness is decided by RULE, never by age: a remount renders the
    // cached pages and requests nothing, unless a write the feed cannot
    // see has happened since its read, or the read showed an author Oxy
    // could not resolve (the mount and reread effects below). Kept for
    // the session, like the slice this replaced — an account switch
    // clears the whole client (`AccountSwitchReset`).
    staleTime: Infinity,
    gcTime: Infinity,
    // One retry policy, owned by `feedService`.
    retry: false,
    // A fast 429 can settle between prefetch and subscription. Mounting
    // an observer must not spend a second request before the reader retries.
    retryOnMount: ({ state }) => classifyFeedFailure(state.error).kind !== 'rateLimited',
  });
}

/**
 * Start a feed's first page before its `<Feed>` mounts — from a route id, or
 * before React renders at all. Only a feed with no state is read, and the
 * feed's observer joins this read rather than starting another. `viewerId` must
 * be the RESOLVED viewer (`undefined` when signed out): the read is cached
 * under that viewer's key and nobody else's. A feed this device serves from
 * SQLite (native, unscoped) is not a query, so it is left to its `<Feed>`.
 */
export function prefetchFeed(queryClient: QueryClient, feed: FeedReadIdentity): void {
  const scoped = Boolean(feed.filters && Object.keys(feed.filters).length > 0);
  if (!resolveUseMemoryFeed(scoped, isDbAvailable())) return;
  startFeedRead(queryClient, feedQueryOptions(feed));
}

function startFeedRead(queryClient: QueryClient, options: ReturnType<typeof feedQueryOptions>) {
  if (queryClient.getQueryState(options.queryKey)) return;
  // Never rejects: a failure is the query's state, which the observer reads.
  void queryClient.prefetchInfiniteQuery(options);
}

/**
 * A replies list read this recently was read for the navigation in progress
 * (the post screen prefetches it from the route id), so mounting does not read
 * it a second time.
 */
const REPLIES_REREAD_AFTER_MS = 10_000;

function ignoreRejection(): void {
  // The failure is already the query's state — the feed renders it from
  // there — and the query function logged it as it failed.
}

/**
 * The feed-query half of {@link useFeedState}: every feed it serves in memory
 * mode — all of web, and every scoped feed on native. One infinite query per
 * feed identity, keyed by viewer, type, profile and filters
 * (`viewerQueryKeys.feed`).
 *
 * The query cache is the retention: a feed that unmounts (web replaces the home
 * feed with `/clips`, or with the composer) renders its cached pages
 * synchronously when it remounts, which is what Bloom's web scroll restoration
 * needs to land on the same rows. A remount requests nothing unless a write has
 * made the held read stale; then it reads page 1 again, never every loaded page.
 */
export function useFeedQuery({
  type,
  userId,
  filters,
  reloadKey,
  isAuthenticated,
  currentUserId,
  enabled,
}: {
  type: FeedType;
  userId?: string;
  filters?: FeedFilters;
  reloadKey?: string | number;
  isAuthenticated?: boolean;
  currentUserId?: string;
  enabled: boolean;
}): Omit<UseFeedStateReturn, 'feedScrollKey'> {
  const queryClient = useQueryClient();

  // At restore, `isAuthenticated` can flip true a tick before `currentUserId`
  // lands. There is no key that read could be cached under — it is neither
  // the anonymous viewer's nor this viewer's — so nothing is read or shown
  // until the id arrives, and the key then carries it.
  const viewerReady = !isAuthenticated || Boolean(currentUserId);
  const active = enabled && viewerReady;
  const viewerId = isAuthenticated ? currentUserId : undefined;

  // Callers rebuild `filters` inline; compared by value so an equal object
  // keeps the same options, and the same `reload`.
  const feed = useDeepCompareMemo(
    (): FeedReadIdentity => ({ type, userId, filters, viewerId }),
    [type, userId, filters, viewerId],
  );
  const options = useMemo(() => feedQueryOptions(feed), [feed]);
  const { queryKey } = options;

  // A cold feed asks for its first page HERE, while the screen around it is
  // still rendering, not from the observer's subscription below — which React
  // only makes once the whole screen has rendered and committed. On a cold load
  // of `/` that put the feed request ~130 ms (4x-throttled mobile profile) after
  // the feed itself had rendered, with the main thread then idle waiting for
  // it. This is TanStack's own `usePrefetchInfiniteQuery`, gated on `active`
  // (it takes no `enabled`): it fires only when the query has no state at all,
  // so a cached, in-flight or failed read is left to the observer, and the
  // observer joins this read rather than starting another.
  if (active) startFeedRead(queryClient, options);

  const {
    data,
    error,
    isFetching,
    isFetchingNextPage,
    fetchStatus,
    hasNextPage,
    fetchNextPage,
    dataUpdatedAt,
  } = useInfiniteQuery({
    ...options,
    enabled: active,
    // An inactive observer (the SQLite half's feeds, a viewer still
    // resolving) leaves an entry that never loads; it is not retention.
    gcTime: active ? options.gcTime : 0,
  });

  const pages = viewerReady ? data?.pages : undefined;
  const content = useMemo(() => foldFeedPages(pages ?? []), [pages]);
  const staleSocialEvidence = useFeedRankingStaleness(feed, dataUpdatedAt, active);
  const slices = useMemo(
    () =>
      staleSocialEvidence
        ? content.slices?.map((slice) => ({ ...slice, socialContext: undefined }))
        : content.slices,
    [content.slices, staleSocialEvidence],
  );

  /**
   * Read the feed from its first page again: a pull-to-refresh, a reload, a
   * rule change, a stale warm start, a pending poll. ONE request — the default
   * refetch reads every loaded page again — and the loaded rows stay on screen
   * until it lands and replaces them.
   */
  const reload = useCallback(async () => {
    // A newer read supersedes whatever is in flight: a late page 2 must
    // never land on top of a fresh page 1.
    await queryClient.cancelQueries({ queryKey, exact: true });
    await queryClient.infiniteQuery({ ...options, pages: 1, staleTime: 0 }).catch(ignoreRejection);
  }, [queryClient, queryKey, options]);

  // A warm start judges the read it holds. A cold feed is already loading
  // itself, so only a cached read is asked about.
  //
  // A thread's replies read again on every navigation (unless the read is the
  // one this navigation just made): the list seeds instantly from the cache
  // (no flash) but server-side changes — new, deleted, duplicate replies —
  // must show on navigation, not only on a hard reload. Freshness
  // wins over scroll preservation there, and a replies list has no
  // deep-scroll context worth keeping.
  //
  // Any other feed reads again only when a write it cannot see postdates its
  // read (`stores/feedStaleness`): an engagement, a lane write, a safety rule
  // or a byline change. The cached rows still render first.
  useEffect(() => {
    if (!active) return;
    const state = queryClient.getQueryState(queryKey);
    if (state?.data === undefined || state.fetchStatus !== 'idle') return;
    const age = Date.now() - state.dataUpdatedAt;
    const stale =
      (feed.type === 'replies'
        ? age > REPLIES_REREAD_AFTER_MS
        : isFeedReadStale(feed, state.dataUpdatedAt)) ||
      (age > UNRESOLVED_AUTHOR_REREAD_DELAYS_MS[0] &&
        state.data.pages.some((page) => hasUnresolvedAuthor(page.items)));
    if (stale) void reload();
  }, [active, queryClient, queryKey, feed, reload]);

  // A changed `reloadKey` (a reselect of the place the reader is on) reads
  // the feed again. The first value is the mount, which loads on its own.
  const reloadKeyRef = useRef(reloadKey);
  useEffect(() => {
    if (reloadKeyRef.current === reloadKey) return;
    reloadKeyRef.current = reloadKey;
    if (active) void reload();
  }, [reloadKey, active, reload]);

  useReloadOnFeedRuleChange(active, reload, feed);

  // Page 1 read again on a bounded backoff, for one of two reasons:
  //  - a federated profile still syncing (`pending`), until posts arrive;
  //  - an author Oxy could not resolve, until Oxy answers. Only while the feed
  //    holds that one page: a reread replaces every loaded page with page 1,
  //    which would pull a reader who has scrolled on out of place. A deeper
  //    feed is read again when it next mounts (the effect above).
  // Every answer is a new read (`dataUpdatedAt`), which arms the next one; a
  // feed of its own, or a new reason, starts with the whole budget.
  const pending = active && pages?.[0]?.pending === true;
  const unresolvedAuthor = active && pages?.length === 1 && hasUnresolvedAuthor(content.items);
  const reread = pending ? 'pending' : unresolvedAuthor ? 'unresolved-author' : undefined;
  useBoundedReread({
    feedKey: queryKey,
    reason: reread,
    delays: REREAD_DELAYS_MS,
    stamp: dataUpdatedAt,
    reload: () => void reload(),
    onExhausted: logRereadExhausted,
  });

  const refresh = useCallback(async () => {
    if (active) await reload();
  }, [active, reload]);

  // The query loads itself when it mounts and when its identity changes, so
  // only a forced call (the empty state's retry) has anything to ask for.
  const fetchInitial = useCallback(
    (forceRefresh: boolean = false) => (forceRefresh ? refresh() : Promise.resolve()),
    [refresh],
  );

  // A late page from a departed descriptor/account must not start a request
  // under the current credentials. Also bound automatic recovery to once per
  // expired cursor even if multiple intersection callbacks share that request.
  const liveQueryRef = useRef<typeof queryKey | null>(queryKey);
  const recoveredCursorRef = useRef<string | null>(null);
  useEffect(() => {
    liveQueryRef.current = queryKey;
    return () => {
      liveQueryRef.current = null;
    };
  }, [queryKey]);

  const loadMore = useCallback(async () => {
    if (!active || !hasNextPage) return;
    // `cancelRefetch: false`: while ANY read of this feed is in flight — a
    // first page included — this joins it rather than cancelling it.
    // `onEndReached` can fire from a render that predates that read.
    const cursor = data?.pages.at(-1)?.nextCursor;
    const recoveryKey = JSON.stringify([queryKey, cursor]);
    if (recoveredCursorRef.current === recoveryKey) return;
    const result = await fetchNextPage({ cancelRefetch: false });
    if (liveQueryRef.current !== queryKey || !cursor || !isFeedCursorExpired(result.error)) return;
    if (recoveredCursorRef.current === recoveryKey) return;
    recoveredCursorRef.current = recoveryKey;
    await reload();
  }, [active, hasNextPage, fetchNextPage, data, queryKey, reload]);

  // Like the read it replaced, a failure is reported only while nothing is in
  // flight: the next read of the feed is what clears it, so there is no error
  // of the query's own to clear here.
  const clearError = useCallback(() => undefined, []);

  // A query that wants to fetch but has no network is `paused`: not fetching, no
  // error, no items. Left alone it renders as "No posts yet", which is a claim
  // about the feed, when the truth is that the device cannot ask. It resumes by
  // itself when the connection returns, so this is a state, not a failure to retry.
  const waitingForNetwork = active && fetchStatus === 'paused' && content.items.length === 0;
  const failureKind: FeedFailureKind | null =
    active && !isFetching
      ? waitingForNetwork
        ? 'offline'
        : error
          ? classifyFeedFailure(error).kind
          : null
      : null;

  return {
    items: content.items,
    slices,
    interstitials: content.interstitials,
    hasMore: hasNextPage,
    isLoading: !viewerReady || isFetching,
    isReadingFirstPage: isFetching && !isFetchingNextPage,
    // A marker, not the transport's message: nothing renders it — the empty
    // state owns its own copy, chosen by `errorKind`.
    error: failureKind ? 'Failed to load' : null,
    errorKind: failureKind,
    pending,
    fetchInitial,
    refresh,
    loadMore,
    clearError,
  };
}
