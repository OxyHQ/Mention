/** Who is asking: the viewer's blocks, follows, privacy, interactions, languages and operated accounts. */
import { inArray } from 'drizzle-orm';
import { getDb, type DatabaseOrTransaction } from '../../../db/postgres';
import { userSettings } from '../../../db/schema/userProfile';
import { loadViewerPostInteractions } from '../../../db/posts/postRepository';
import { loadResumePositions } from '../../watch/watchHistory';
import { findFederatedVisibilityOptOuts } from '../../../db/federation/actorRepository';
import { getRuntimeOxyClient } from '../../../runtime/oxyClient';
import {
  getBlockedUserIds,
  getRestrictedUserIds,
  getFollowingIds,
  getFollowerIds,
} from '../../../utils/privacyHelpers';
import { logger } from '../../../utils/logger';
import {
  DEFAULT_PRIVACY,
  readEngagementCountPrivacy,
} from '../../engagement/engagementCountPrivacy';
import { listOperatedChannelIds } from '../../accounts/publishAsAccount';
import { languageLadder, loadViewerLanguages } from '../../../utils/viewerLanguage';
import type { ExtendedViewerContext, HydrationOptions, RawPost, ViewerContext } from './types';
import { mayNeedCurrentChannelAuthority } from './readability';
import { resolveId } from './postId';
import { readableCatalogFilms } from '../../watch/filmCatalog';
import { geoRestrictedPostIds } from '../../moderation/directives/postGeoRestrictions';
import { PostVisibility } from '@mention/shared-types';

/**
 * The viewer's ordered language preference ({@link languageLadder}): an
 * explicit `?lang`, then the viewer's Oxy account locales — which the feed
 * already resolved and threads in, and which every other caller reads here
 * through the same {@link loadViewerLanguages} — then `Accept-Language`.
 * Fail-soft: an unresolvable viewer simply contributes no account locales.
 */
async function buildLanguageCandidates(
  viewerId: string | undefined,
  options: HydrationOptions | undefined,
): Promise<string[]> {
  const accountLanguages =
    options?.viewerLanguages ?? (await loadViewerLanguages(viewerId, options?.oxyClient));
  return languageLadder(options?.requestLanguages, accountLanguages);
}

export async function buildViewerContext(
  posts: object[],
  viewerId?: string,
  options?: HydrationOptions,
  accessDb?: DatabaseOrTransaction,
): Promise<ExtendedViewerContext> {
  const context: ExtendedViewerContext = {
    viewerId,
    languageCandidates: [],
    blockedIds: new Set<string>(),
    restrictedIds: new Set<string>(),
    follows: new Set<string>(),
    followedBy: new Set<string>(),
    likedPosts: new Set<string>(),
    savedPosts: new Set<string>(),
    boostedPosts: new Set<string>(),
    privateProfileIds: new Set<string>(),
    operatedAccountIds: new Set<string>(options?.operatedAccountIds ?? []),
    readableCatalogPostIds: new Map<string, string>(),
    geoRestrictedPostIds: new Set<string>(),
    includeFullArticleBody: options?.includeFullArticleBody ?? true,
    includeFullMetadata: options?.includeFullMetadata ?? true,
  };

  // Collect unique author IDs for profile visibility check
  const authorIds = Array.from(
    new Set(
      posts
        .map((p) => (p as RawPost)?.oxyUserId)
        .filter(Boolean)
        .map((id) => String(id)),
    ),
  );

  const client = options?.oxyClient;
  const viewerRelations = viewerId && !accessDb ? options?.loadViewerRelations?.() : undefined;
  // These reads share no inputs beyond the request. Await them together so
  // languages, author settings, privacy and graph latency do not add up.
  // Privacy rejection still rejects hydration before any post is emitted.
  await Promise.all([
    (async () => {
      // Access checks do not render translations or need identity-summary DB reads.
      if (!accessDb) context.languageCandidates = await buildLanguageCandidates(viewerId, options);
    })(),
    (async () => {
      // Load ALL author settings in one query (profile visibility + engagement privacy)
      // This avoids a separate query in buildAuthorPrivacyMap.
      //
      // It is also the ONLY `user_settings` read a hydration makes. There used to
      // be a second one, a few hundred lines below, that loaded the VIEWER's own
      // four counter flags into the context — per-statement instrumentation put
      // `user_settings` at two of the eight round trips one hydration costs. It
      // went, rather than being folded into this batch, because the value it
      // loaded was never read by anything and could not have been correct if it
      // were: the four flags belong to a post's AUTHOR and hide a counter from
      // everyone (see `engagementCountPrivacy.ts`), so the viewer's own copy of
      // them says what the viewer discloses on THEIR posts — not what they may be
      // shown on someone else's.
      if (authorIds.length > 0) {
        try {
          const allAuthorSettings = await loadPrivacySettings(authorIds, accessDb);

          // Pre-populate author privacy map for reuse in buildAuthorPrivacyMap
          const authorPrivacyCache = new Map<string, typeof DEFAULT_PRIVACY>();
          for (const row of allAuthorSettings) {
            const authorId = row.oxyUserId;

            // Track private profiles
            if (row.profileVisibility === 'private' || row.profileVisibility === 'followers_only') {
              context.privateProfileIds.add(authorId);
            }

            // Cache engagement privacy for buildAuthorPrivacyMap
            // The columns are flat and `NOT NULL`, so the row IS a
            // `CountPrivacySource`. Read through the shared helper anyway: the
            // realtime broadcaster hides exactly what this DTO hides, and a fifth
            // counter must not be able to land in one surface only.
            authorPrivacyCache.set(authorId, readEngagementCountPrivacy(row));
          }

          // Set defaults for authors without settings
          for (const authorId of authorIds) {
            if (!authorPrivacyCache.has(authorId)) {
              authorPrivacyCache.set(authorId, { ...DEFAULT_PRIVACY });
            }
          }

          context._authorPrivacyCache = authorPrivacyCache;
        } catch (error) {
          // Authorization must fail closed if local privacy cannot be read.
          if (accessDb) throw error;
          logger.warn('[PostHydration] Failed to load author settings:', error);
        }
      }
    })(),
    (async () => {
      // A signed-out viewer, and a federated author who hides from signed-out
      // readers at their origin (Bluesky's `!no-unauthenticated`). Joining
      // the private-profile set is exactly right: that gate admits followers
      // and owners, and a signed-out viewer is neither.
      if (viewerId || authorIds.length === 0) return;
      try {
        const optOuts = await findFederatedVisibilityOptOuts(authorIds, accessDb);
        for (const [authorId, optOut] of optOuts) {
          if (optOut.requiresSignIn) context.privateProfileIds.add(authorId);
        }
      } catch (error) {
        // The same failure policy as the author settings read above.
        if (accessDb) throw error;
        logger.warn('[PostHydration] Failed to load federated visibility opt-outs:', error);
      }
    })(),
    (async () => {
      if (!viewerId) return;
      // Feed path: the controller resolved both lists ONCE, up front — do NOT ask
      // Oxy again. See `viewerPrivacy` on `HydrationOptions`; this is the same
      // deduplication `viewerGraph` performs immediately below.
      const threadedPrivacy = (await viewerRelations)?.viewerPrivacy ?? options?.viewerPrivacy;
      const [blockedIds, restrictedIds] = threadedPrivacy
        ? [threadedPrivacy.blockedIds, threadedPrivacy.restrictedIds]
        : await Promise.all([
            getBlockedUserIds(client, viewerId, accessDb ? { fresh: true } : undefined),
            getRestrictedUserIds(client, viewerId, accessDb ? { fresh: true } : undefined),
          ]);

      blockedIds.forEach((id) => context.blockedIds.add(String(id)));
      restrictedIds.forEach((id) => context.restrictedIds.add(String(id)));
    })(),
    (async () => {
      if (!viewerId) return;
      const threadedGraph = (await viewerRelations)?.viewerGraph ?? options?.viewerGraph;
      if (threadedGraph) {
        // Feed path: the viewer graph was already resolved ONCE by
        // `loadViewerFeedContext` (in parallel with the rest of the context) and
        // threaded here — do NOT re-fetch it from Oxy. This is the deduplication
        // that guarantees getUserFollowing/getUserFollowers hit Oxy at most once per
        // feed request.
        threadedGraph.followingIds.forEach((id) => context.follows.add(String(id)));
        threadedGraph.followerIds.forEach((id) => context.followedBy.add(String(id)));
      } else {
        // Non-feed callers (post detail, notifications, profile, search) do not
        // pre-resolve the graph — fall back to the live Oxy fetch (unchanged).
        try {
          const oxyForFollows = client || getRuntimeOxyClient();
          const [followingIds, followerIds] = await Promise.all([
            getFollowingIds(viewerId, oxyForFollows, accessDb ? { fresh: true } : undefined).catch(
              (error: unknown) => {
                logger.warn('[PostHydration] getUserFollowing failed:', error);
                return [];
              },
            ),
            getFollowerIds(viewerId, oxyForFollows, accessDb ? { fresh: true } : undefined).catch(
              (error: unknown) => {
                logger.warn('[PostHydration] getUserFollowers failed:', error);
                return [];
              },
            ),
          ]);

          followingIds.forEach((id) => context.follows.add(String(id)));
          followerIds.forEach((id) => context.followedBy.add(String(id)));
        } catch (error) {
          logger.warn('[PostHydration] Failed to load follower/following context:', error);
        }
      }
    })(),
  ]);

  if (!viewerId) return context;

  // LAST, because it reads the follow graph and the restriction/private-profile
  // sets built above: whether a post is withheld from this viewer at all is
  // what decides if the round trip is worth making.
  await resolveCurrentChannelAuthority(posts, context, options);

  return context;
}

/**
 * Ask Oxy which channels this viewer currently operates — but only if a post
 * in this batch is one where the answer could change the verdict.
 *
 * ## Why the answer cannot simply be read off the post
 *
 * A channel post carries the human who wrote it in `writtenByOxyUserId`, free
 * and already in hand, and the ACL used to admit them on that alone. It is the
 * wrong column for the question. It is written once, at creation
 * (`PostCreationService`), and never again — not when a colleague rewrites the
 * post, and not when its writer leaves the channel. So it answered "yes" for a
 * removed member for as long as they held the post id, over an editorial queue
 * whose entire value is being embargoed, and over edits made after they left.
 *
 * Current membership lives in Oxy's account graph and nowhere else, so proving
 * it costs a round trip. `GET /accounts` is anchored on the AUTHENTICATED
 * OPERATOR — a service credential cannot ask it on someone's behalf — which is
 * why the caller hands over its own client rather than hydration holding one.
 *
 * ## What stops this landing on a feed
 *
 * {@link mayNeedCurrentChannelAuthority}, evaluated over columns already
 * fetched. A published, public post asks Oxy nothing however it was authored,
 * which is every channel post on every feed, in search, and on the profile.
 * What is left is a post WITHHELD from this viewer that an account authored on
 * somebody's behalf — the exact set the departed-writer clause used to decide,
 * and rare enough on the id-based surfaces to be worth one `GET /accounts`.
 *
 * ONE call for the whole batch, not one per post, and only ever after the free
 * checks have failed to admit the viewer on their own.
 *
 * ## Two ways this deliberately does nothing
 *
 * An explicit `operatedAccountIds` wins outright, empty array included: a
 * caller that resolved the set itself (`getScheduledPosts`, which scopes its
 * query with the same list) must not have a second, later resolution disagree
 * with the one its query used.
 *
 * No reader means no answer, and no answer means refusal — `listOperatedChannelIds`
 * fail-softs to `[]` on an Oxy outage for the same reason. Both directions are
 * narrow-not-wide: the cost is a member briefly unable to read their own queued
 * post, never a stranger able to.
 */
export async function resolveCurrentChannelAuthority(
  posts: object[],
  context: ExtendedViewerContext,
  options: HydrationOptions | undefined,
): Promise<void> {
  if (!context.viewerId || context._channelAuthorityResolved) return;
  if (options?.operatedAccountIds !== undefined) return;
  const reader = options?.operatedAccountReader;
  if (!reader) return;
  if (!posts.some((post) => mayNeedCurrentChannelAuthority(post as RawPost, context))) return;

  for (const accountId of await listOperatedChannelIds(reader)) {
    context.operatedAccountIds.add(accountId);
  }
  context._channelAuthorityResolved = true;
}

/**
 * Which catalog films among these posts this reader may read as any post
 * (`readableCatalogFilmIds`): published, and allowed by their country and age.
 *
 * Asked only when a post of the batch has the `catalog` visibility and is
 * published, so a feed, which never lists one, asks nothing; a repost or quote of
 * a film, or a reply under one, asks once for the films it names. A post already
 * answered for is not asked again. A failed read admits no film (the post stays
 * its owner's), and in an access check (`accessDb`) it rejects, as every other
 * read of the context does.
 */
export async function resolveReadableCatalogFilms(
  posts: readonly object[],
  context: ExtendedViewerContext,
  options: HydrationOptions | undefined,
  accessDb?: DatabaseOrTransaction,
): Promise<void> {
  context._catalogPostsResolved ??= new Set<string>();
  const resolved = context._catalogPostsResolved;
  const ids = [
    ...new Set(
      (posts as RawPost[])
        .filter(
          (post) =>
            post?.visibility === PostVisibility.CATALOG &&
            (post.status ?? 'published') === 'published',
        )
        .map((post) => resolveId(post))
        .filter((id) => id && !resolved.has(id)),
    ),
  ];
  if (!ids.length) return;
  try {
    const readable = await readableCatalogFilms(
      ids,
      options?.catalogReader ?? { country: null },
      accessDb,
    );
    for (const [id, slug] of readable) context.readableCatalogPostIds.set(id, slug);
    for (const id of ids) resolved.add(id);
  } catch (error) {
    if (accessDb) throw error;
    logger.warn('[PostHydration] Failed to read catalog films:', error);
  }
}

/**
 * Which of these posts a `geo_restrict` directive withholds from this reader (`geoRestrictedPostIds`):
 * the reader's PROVEN country (`options.catalogReader.country`, from `readerCountry`) is one of the
 * post's countries. A reader with no proven country asks nothing and is withheld nothing.
 *
 * One indexed read per batch, for the posts not answered for yet. The read fails CLOSED: a legal
 * restriction that could not be read must not be served around, so the hydration (or the access
 * check) rejects like every other privacy read of the context.
 */
export async function resolveGeoRestrictedPosts(
  posts: readonly object[],
  context: ExtendedViewerContext,
  options: HydrationOptions | undefined,
  accessDb?: DatabaseOrTransaction,
): Promise<void> {
  const country = options?.catalogReader?.country;
  if (!country) return;
  context._geoPostsResolved ??= new Set<string>();
  const resolved = context._geoPostsResolved;
  const ids = [
    ...new Set(
      (posts as RawPost[]).map((post) => resolveId(post)).filter((id) => id && !resolved.has(id)),
    ),
  ];
  if (!ids.length) return;
  const restricted = await geoRestrictedPostIds(ids, country, accessDb);
  context.geoRestrictedPostIds ??= new Set<string>();
  for (const id of restricted) context.geoRestrictedPostIds.add(id);
  for (const id of ids) resolved.add(id);
}

/**
 * The privacy columns of `user_settings` for a set of accounts.
 *
 * ONE reader for every site that needs them (author privacy, profile
 * visibility, the viewer's own preference), so four call sites do not each
 * rebuild the same defaults.
 * A row's ABSENCE is meaningful — it means "never saved settings" — so the
 * caller applies `DEFAULT_PRIVACY` rather than this returning a padded map.
 */
export async function loadPrivacySettings(
  oxyUserIds: string[],
  db: DatabaseOrTransaction = getDb(),
): Promise<
  Array<{
    oxyUserId: string;
    profileVisibility: string | null;
    hideLikeCounts: boolean;
    hideShareCounts: boolean;
    hideReplyCounts: boolean;
    hideSaveCounts: boolean;
  }>
> {
  if (oxyUserIds.length === 0) return [];
  return db
    .select({
      oxyUserId: userSettings.oxyUserId,
      profileVisibility: userSettings.privacyProfileVisibility,
      hideLikeCounts: userSettings.privacyHideLikeCounts,
      hideShareCounts: userSettings.privacyHideShareCounts,
      hideReplyCounts: userSettings.privacyHideReplyCounts,
      hideSaveCounts: userSettings.privacyHideSaveCounts,
    })
    .from(userSettings)
    .where(inArray(userSettings.oxyUserId, oxyUserIds));
}

/**
 * The viewer's likes, saves, reposts and (for `videoPostIds`, the posts that carry a video) where
 * they stopped watching. The two reads run side by side and fail soft independently: a post
 * without its flags or its resume position still renders.
 */
export async function populateViewerInteractions(
  postIds: string[],
  viewerContext: ViewerContext,
  videoPostIds: readonly string[] = [],
): Promise<void> {
  const viewerId = viewerContext.viewerId;
  if (!viewerId || postIds.length === 0) {
    return;
  }

  await Promise.all([
    (async () => {
      try {
        const flags = {
          liked: viewerContext.likedPosts,
          saved: viewerContext.savedPosts,
          reposted: viewerContext.boostedPosts,
        };
        for (const { postId, kind } of await loadViewerPostInteractions(viewerId, postIds)) {
          if (postId) flags[kind].add(postId);
        }
      } catch (error) {
        logger.error('[PostHydration] Failed to populate viewer interactions:', error);
      }
    })(),
    (async () => {
      if (videoPostIds.length === 0) return;
      try {
        viewerContext.resumePositions = await loadResumePositions(viewerId, videoPostIds);
      } catch (error) {
        logger.warn('[PostHydration] Failed to load resume positions:', error);
      }
    })(),
  ]);
}
