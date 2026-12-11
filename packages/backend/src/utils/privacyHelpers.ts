import type { SafetyRequester } from '@oxy.so/contracts';
import { createCache } from './cache';
import { getServiceOxyClient } from './oxyHelpers';
import { ApiError } from './error';
import { logger } from './logger';

/**
 * Privacy visibility constants
 */
export const ProfileVisibility = {
  PUBLIC: 'public',
  PRIVATE: 'private',
  FOLLOWERS_ONLY: 'followers_only',
} as const;

export type ProfileVisibilityType = (typeof ProfileVisibility)[keyof typeof ProfileVisibility];

/**
 * Minimal interface for the OxyServices methods we need. Return types are
 * deliberately `unknown` because the Oxy privacy/follow endpoints have several
 * historical response shapes; the `extract*`/`readIdRef` helpers below narrow
 * them defensively at the boundary.
 */
export interface OxyClient {
  /** Owner-only profile read, available on session-scoped clients. */
  users?: {
    me(): Promise<{ id: string; languages?: string[] }>;
  };
  privacy: {
    blocked(): Promise<unknown[]>;
    restricted(): Promise<unknown[]>;
  };
  follows: {
    following(userId: string): Promise<unknown>;
    followers(userId: string): Promise<unknown>;
    /**
     * The viewer's OWN graph as ONE ids-only payload (`GET /users/me/graph`):
     * following + mutuals + blocked, each server-bounded. Prefer it over
     * `follows.following` wherever only the ids are needed — that route hydrates a
     * full user DTO per follow, which is a far heavier response for the same
     * answer, and is unbounded where this one is capped server-side.
     *
     * The viewer is derived from the client's own credential, so this is only
     * meaningful on a viewer-scoped client (`createScopedOxyClient`).
     */
    viewerGraph(): Promise<unknown>;
    /**
     * The viewer's OWN mutual-follow ids (`GET /users/mutual-ids`) and
     * follows-of-follows ids (`GET /users/follows-of-follows-ids`). Oxy derives
     * the viewer from the credential, so like {@link viewerGraph} these are only
     * meaningful on a viewer-scoped client: a process-wide service client has no
     * viewer and is answered `[]`.
     */
    mutualIds(params?: { limit?: number }): Promise<string[]>;
    followsOfFollowsIds(params?: { limit?: number }): Promise<string[]>;
  };
}

/** Read a string-or-`{_id}` reference, returning the resolved id string when present. */
function readIdRef(value: unknown): string | undefined {
  if (typeof value === 'string') return value;
  const nested = readProp(value, '_id');
  return typeof nested === 'string' ? nested : undefined;
}

/** Read a property off an unknown object-like value, else undefined. */
function readProp(value: unknown, key: string): unknown {
  return value && typeof value === 'object' ? (value as Record<string, unknown>)[key] : undefined;
}

/** First string-valued property among the candidates, else undefined. */
function firstStringProp(value: unknown, keys: string[]): string | undefined {
  for (const key of keys) {
    const candidate = readProp(value, key);
    if (typeof candidate === 'string' && candidate.length > 0) return candidate;
  }
  return undefined;
}

/**
 * Extract user ID from blocked/restricted user entry
 * Handles different response formats from Oxy API
 */
function extractUserIdFromBlockedRestricted(entry: unknown): string | undefined {
  if (!entry) return undefined;

  const blockedId = readProp(entry, 'blockedId');
  if (blockedId) {
    return readIdRef(blockedId);
  }
  const restrictedId = readProp(entry, 'restrictedId');
  if (restrictedId) {
    return readIdRef(restrictedId);
  }
  return firstStringProp(entry, ['id', '_id', 'userId', 'targetId']);
}

/**
 * Check if an error is a network error (transient, can be retried)
 */
function isNetworkError(error: unknown): boolean {
  if (!error) return false;
  // Check for network error indicators
  const message = readProp(error, 'message');
  return (
    readProp(error, 'code') === 'NETWORK_ERROR' ||
    readProp(error, 'status') === 0 ||
    (typeof message === 'string' && message.toLowerCase().includes('network'))
  );
}

function getErrorStatus(error: unknown): number | undefined {
  const status =
    readProp(error, 'status') ??
    readProp(error, 'statusCode') ??
    readProp(readProp(error, 'response'), 'status');
  return typeof status === 'number' ? status : undefined;
}

function getErrorCode(error: unknown): string | undefined {
  const rawCode = readProp(error, 'code');
  return typeof rawCode === 'string' && rawCode.length <= 64 ? rawCode : undefined;
}

function isAuthContextError(error: unknown): boolean {
  if (!error) return false;
  const status = getErrorStatus(error);
  if (status === 401 || status === 403) return true;

  const rawCode = readProp(error, 'code');
  const code = typeof rawCode === 'string' ? rawCode.toUpperCase() : '';
  if (code === 'UNAUTHORIZED' || code === 'FORBIDDEN') return true;

  const rawMessage = readProp(error, 'message');
  const message = typeof rawMessage === 'string' ? rawMessage.toLowerCase() : '';
  return message.includes('authorization header') || message.includes('unauthorized');
}

/**
 * An authenticated viewer privacy read was rejected upstream (Oxy answered 401
 * or 403). Callers must propagate this error: treating it as an empty relation
 * set can disclose blocked/restricted accounts.
 *
 * It is an {@link ApiError} (503, `PRIVACY_CONTEXT_REJECTED`), so a handler that
 * answers typed errors says "this service cannot answer now" instead of a bare
 * 500: the lists are read on Mention's own credential acting for the person, so
 * a refusal is Mention's authority to settle with Oxy, never the reader's fault,
 * and never a reason to sign them out. `status` and `code` keep what Oxy said,
 * for the log line.
 */
export class OxyPrivacyAuthorizationError extends ApiError {
  readonly status?: number;
  readonly upstreamCode?: string;
  readonly listType: 'blocked' | 'restricted';

  constructor(listType: 'blocked' | 'restricted', upstreamError: unknown) {
    super(
      503,
      `Oxy rejected the delegated ${listType} privacy context`,
      'PRIVACY_CONTEXT_REJECTED',
    );
    this.name = 'OxyPrivacyAuthorizationError';
    this.status = getErrorStatus(upstreamError);
    this.upstreamCode = getErrorCode(upstreamError);
    this.listType = listType;
  }
}

/**
 * Oxy could not provide an authoritative privacy list. Authenticated request
 * paths must fail closed instead of treating an outage or malformed response as
 * proof that the viewer has no blocks/restrictions.
 *
 * It is an {@link ApiError} (503) so every handler that already answers typed
 * errors tells the client "try again" rather than a generic 500: the viewer did
 * nothing wrong and the same request succeeds once Oxy answers. The upstream
 * status and code are kept for the log line, not the response.
 */
export class OxyPrivacyUnavailableError extends ApiError {
  readonly listType: 'blocked' | 'restricted';
  readonly upstreamStatus?: number;
  readonly upstreamCode?: string;
  readonly network: boolean;

  constructor(listType: 'blocked' | 'restricted', upstreamError: unknown) {
    super(
      503,
      `Oxy could not resolve the delegated ${listType} privacy context`,
      'PRIVACY_CONTEXT_UNAVAILABLE',
    );
    this.name = 'OxyPrivacyUnavailableError';
    this.listType = listType;
    this.upstreamStatus = getErrorStatus(upstreamError);
    this.upstreamCode = getErrorCode(upstreamError);
    this.network = isNetworkError(upstreamError);
  }
}

/**
 * Per-viewer cache for the viewer's RELATIONS as Oxy owns them — blocked,
 * restricted, following, followers.
 *
 * WHY: these four lists are read on nearly every authenticated request (the
 * feed reads all four, post detail and hydration's unthreaded fallback the
 * same), each read is an Oxy round trip on the critical path, and Oxy charges
 * them to the viewer's own rate budget. So a reader scrolling spent their budget
 * on their own behalf and then got 429s — and because the blocked/restricted
 * reads fail CLOSED (an empty list would disclose the accounts the viewer hid),
 * what they saw was a 500 on every feed request. The lists themselves had not
 * changed at all.
 *
 * Stale-while-revalidate is what makes fail-closed survivable: an entry younger
 * than {@link VIEWER_RELATIONS_FRESH_MS} is served as-is, an older one is served
 * immediately while ONE refresh runs behind the response, and the entry is
 * RETAINED for {@link VIEWER_RELATIONS_RETENTION_SECONDS} so a refresh that
 * fails keeps answering from the last list Oxy confirmed. Fail-closed still
 * applies where it must: a viewer with no retained entry propagates the error
 * rather than being served "blocks nobody".
 *
 * Staleness is bounded on both ends. Oxy busts its own graph cache on every
 * block/unblock/follow write, and a client that writes one asks Mention to drop
 * these entries ({@link invalidateViewerRelations}, `POST /api/privacy/refresh`),
 * so the freshness window is the backstop for writes nobody told us about — not
 * the normal path by which a new block or follow takes effect.
 *
 * A retained entry is only ever served to the viewer it belongs to, and these
 * lists only ever shape that viewer's own reading, so serving one while Oxy is
 * unreachable cannot disclose anything.
 */
const VIEWER_RELATIONS_FRESH_MS = 30 * 1000;
const VIEWER_RELATIONS_RETENTION_SECONDS = 30 * 60;
const VIEWER_RELATIONS_KEY_PREFIX = 'mtn:viewer:relations:v1:';

/** The four lists, each cached under its own key. */
type ViewerRelation = 'blocked' | 'restricted' | 'following' | 'followers';

const VIEWER_RELATIONS: readonly ViewerRelation[] = [
  'blocked',
  'restricted',
  'following',
  'followers',
];

const viewerRelationsCache = createCache({
  name: 'viewerRelationsCache',
  ttlSeconds: VIEWER_RELATIONS_RETENTION_SECONDS,
  staleAfterMs: VIEWER_RELATIONS_FRESH_MS,
});

function viewerRelationKey(relation: ViewerRelation, viewerId: string): string {
  return `${VIEWER_RELATIONS_KEY_PREFIX}${relation}:${viewerId}`;
}

/**
 * Drop a viewer's cached relations so their next read resolves from Oxy. Called
 * by `POST /api/privacy/refresh` after the client blocks, restricts, follows or
 * unfollows.
 */
export async function invalidateViewerRelations(viewerId: string): Promise<void> {
  await viewerRelationsCache.delete(
    VIEWER_RELATIONS.map((relation) => viewerRelationKey(relation, viewerId)),
  );
}

/**
 * Read one of the viewer's relation lists through the cache above.
 *
 * `viewerId` is what keys it, so a caller that does not know whose list this is
 * (the MCP delegated client resolves its viewer elsewhere) reads straight
 * through to Oxy — uncached, exactly as before.
 *
 * Returns a fresh array per call: callers push federated ids onto what they
 * receive, and a cached array handed out twice would accumulate them.
 */
async function cachedRelation(
  relation: ViewerRelation,
  viewerId: string | undefined,
  read: () => Promise<string[]>,
  options?: RelationReadOptions,
): Promise<string[]> {
  if (!viewerId) return read();
  const key = viewerRelationKey(relation, viewerId);
  const ids = options?.fresh
    ? await viewerRelationsCache.getOrComputeConfirmed(key, read)
    : await viewerRelationsCache.getOrCompute(key, read);
  return [...ids];
}

/**
 * How a caller that AUTHORIZES something reads a relation list (`fresh`): a
 * list Oxy confirmed within {@link VIEWER_RELATIONS_FRESH_MS} is used as is, an
 * older one is read from Oxy again while the caller waits (never served stale
 * behind a refresh), and only when Oxy cannot answer is the last list it
 * confirmed used, as {@link cachedRelation}'s feed reads already do.
 *
 * Every action on a post (a like, a save, a view counted, a reply, its replies
 * and quotes) asks `canRequestReadPost` first. It read all four lists from Oxy
 * uncached, each read charged to the person's own Oxy rate budget, so a person
 * who scrolled and tapped for a while spent it, every list came back 429, and
 * the blocked/restricted half, which fails closed, answered each reply with a
 * 503 (`PRIVACY_CONTEXT_UNAVAILABLE`) although nothing had changed. A block or a
 * follow the person makes drops these entries (`invalidateViewerRelations`), and
 * a viewer never resolved still fails closed.
 */
export interface RelationReadOptions {
  fresh?: boolean;
}

/**
 * Get user IDs from Oxy privacy API (blocked or restricted users)
 * @param getUserList - Function to fetch the user list from Oxy API
 * @param listType - Type of list for error logging ('blocked' or 'restricted')
 * @returns Array of user IDs
 */
async function readPrivacyList(
  getUserList: () => Promise<unknown[]>,
  listType: 'blocked' | 'restricted',
): Promise<string[]> {
  try {
    const users = await getUserList();
    return users.map(extractUserIdFromBlockedRestricted).filter((id): id is string => Boolean(id));
  } catch (error) {
    if (isAuthContextError(error)) {
      logger.warn(
        `[OxyPrivacy] Rejecting request because ${listType} privacy authorization failed`,
        {
          status: getErrorStatus(error),
          code: getErrorCode(error),
        },
      );
      throw new OxyPrivacyAuthorizationError(listType, error);
    }

    // Never log the upstream error object: HTTP client errors can contain the
    // request headers (including bearer credentials). The bounded fields below
    // are enough for operations while keeping private requests fail-closed.
    logger.warn(`[OxyPrivacy] Rejecting request because ${listType} privacy resolution failed`, {
      status: getErrorStatus(error),
      code: getErrorCode(error),
      network: isNetworkError(error),
    });
    throw new OxyPrivacyUnavailableError(listType, error);
  }
}

/** {@link readPrivacyList} through the per-viewer relations cache. */
async function getUserIdsFromPrivacyList(
  getUserList: () => Promise<unknown[]>,
  listType: 'blocked' | 'restricted',
  viewerId?: string,
  options?: RelationReadOptions,
): Promise<string[]> {
  return cachedRelation(listType, viewerId, () => readPrivacyList(getUserList, listType), options);
}

/**
 * Get blocked user IDs for the authenticated user from Oxy
 * @param client - OxyServices instance (per-request, with auth token set)
 * @param viewerId - whose list this is; keys the per-viewer cache (see
 *   {@link invalidateViewerRelations}). Omitted ⇒ read straight from Oxy.
 */
export async function getBlockedUserIds(
  client?: OxyClient,
  viewerId?: string,
  options?: RelationReadOptions,
): Promise<string[]> {
  if (!client) {
    throw new OxyPrivacyUnavailableError('blocked', {
      code: 'MISSING_PRIVACY_CLIENT',
    });
  }
  return getUserIdsFromPrivacyList(() => client.privacy.blocked(), 'blocked', viewerId, options);
}

/** Oxy's per-call ceiling for `safety.profileAccessBatch`. */
const PROFILE_ACCESS_BATCH_MAX = 100;

/**
 * The accounts among `accountIds` that a block separates from the requester, in
 * EITHER direction: the requester blocked them, or they blocked the requester.
 *
 * Oxy owns blocks and keeps them private to the account that set them, so the
 * requester's own proof is what lets Oxy answer, and its safety graph answers
 * both directions (`decideProfiles`: a block row in either direction is
 * `blocked`). This is the one two-way block read; the requester's own block
 * list (`getBlockedUserIds`) covers one direction only. Rejections propagate:
 * an unanswered check is never read as "no block".
 */
export async function blockedEitherWay(
  requester: SafetyRequester,
  accountIds: readonly string[],
): Promise<Set<string>> {
  const ids = [...new Set(accountIds.filter(Boolean))];
  const blocked = new Set<string>();
  for (let index = 0; index < ids.length; index += PROFILE_ACCESS_BATCH_MAX) {
    const { items } = await getServiceOxyClient().safety.profileAccessBatch(
      { subjectAccountIds: ids.slice(index, index + PROFILE_ACCESS_BATCH_MAX) },
      requester,
    );
    for (const item of items)
      if (item.decision.reason === 'blocked') blocked.add(item.subjectAccountId);
  }
  return blocked;
}

/**
 * The accounts among `accountIds` whose profile the requester may see, by Oxy's own decision
 * (`decideProfiles`): not one a block separates from them either way, not a private account they
 * do not follow, not one a supervision policy keeps from them. The same batch as
 * {@link blockedEitherWay}, read for `allowed` rather than for one reason. Rejections propagate:
 * an unanswered check is never read as "allowed".
 */
export async function profilesVisibleTo(
  requester: SafetyRequester,
  accountIds: readonly string[],
): Promise<Set<string>> {
  const ids = [...new Set(accountIds.filter(Boolean))];
  const visible = new Set<string>();
  for (let index = 0; index < ids.length; index += PROFILE_ACCESS_BATCH_MAX) {
    const { items } = await getServiceOxyClient().safety.profileAccessBatch(
      { subjectAccountIds: ids.slice(index, index + PROFILE_ACCESS_BATCH_MAX) },
      requester,
    );
    for (const item of items) if (item.decision.allowed) visible.add(item.subjectAccountId);
  }
  return visible;
}

/**
 * Get restricted user IDs for the authenticated user from Oxy
 * @param client - OxyServices instance (per-request, with auth token set)
 * @param viewerId - whose list this is; keys the per-viewer cache (see
 *   {@link invalidateViewerRelations}). Omitted ⇒ read straight from Oxy.
 */
export async function getRestrictedUserIds(
  client?: OxyClient,
  viewerId?: string,
  options?: RelationReadOptions,
): Promise<string[]> {
  if (!client) {
    throw new OxyPrivacyUnavailableError('restricted', {
      code: 'MISSING_PRIVACY_CLIENT',
    });
  }
  return getUserIdsFromPrivacyList(
    () => client.privacy.restricted(),
    'restricted',
    viewerId,
    options,
  );
}

/**
 * The viewer's FOLLOWING ids, through the per-viewer relations cache.
 *
 * Soft-fail is the caller's, not this function's: a cold read that Oxy refuses
 * propagates, and every caller already degrades a follow-graph failure to an
 * empty list (a ranking signal, never an access decision — the access checks
 * below deny on failure instead). What the cache adds is that a LATER failure no
 * longer degrades anything: the last list Oxy confirmed is served instead.
 *
 * @param viewerId - whose list this is; keys the cache. Omitted ⇒ uncached.
 */
export async function getFollowingIds(
  viewerId: string | undefined,
  client: OxyClient,
  options?: RelationReadOptions,
): Promise<string[]> {
  return cachedRelation(
    'following',
    viewerId,
    async () => extractFollowingIds(await client.follows.following(viewerId ?? '')),
    options,
  );
}

async function fetchFollowerIds(client: OxyClient, userId: string): Promise<string[]> {
  return extractFollowersIds(await client.follows.followers(userId));
}

/** The viewer's FOLLOWER ids, through the same cache. See {@link getFollowingIds}. */
export async function getFollowerIds(
  viewerId: string | undefined,
  client: OxyClient,
  options?: RelationReadOptions,
): Promise<string[]> {
  return cachedRelation(
    'followers',
    viewerId,
    async () => fetchFollowerIds(client, viewerId ?? ''),
    options,
  );
}

/**
 * Extract user IDs from an Oxy following response.
 *
 * Handles every shape the Oxy graph endpoints return: `follows.following`'s
 * hydrated `{ following: User[] }` (and its bare-array variant), and the
 * consolidated viewer graph's ids-only `{ followingIds: string[] }`.
 */
export function extractFollowingIds(followingRes: unknown): string[] {
  const following = readProp(followingRes, 'following') ?? readProp(followingRes, 'followingIds');
  const followingList: unknown[] = Array.isArray(following)
    ? following
    : Array.isArray(followingRes)
      ? followingRes
      : [];

  return followingList
    .map((u): string | undefined =>
      typeof u === 'string'
        ? u
        : (firstStringProp(u, ['id', '_id', 'userId']) ??
          firstStringProp(readProp(u, 'user'), ['id']) ??
          firstStringProp(readProp(u, 'profile'), ['id']) ??
          firstStringProp(u, ['targetId'])),
    )
    .filter((id): id is string => Boolean(id));
}

/**
 * Extract user IDs from Oxy followers response
 * Handles various response formats from Oxy API
 */
export function extractFollowersIds(followersRes: unknown): string[] {
  const followers = readProp(followersRes, 'followers');
  const followersList: unknown[] = Array.isArray(followers)
    ? followers
    : Array.isArray(followersRes)
      ? followersRes
      : [];

  return followersList
    .map((entry): string | undefined => {
      if (typeof entry === 'string') {
        return entry;
      }
      return (
        firstStringProp(entry, ['id', '_id', 'userId', 'oxyUserId']) ??
        firstStringProp(readProp(entry, 'user'), ['id']) ??
        firstStringProp(readProp(entry, 'profile'), ['id']) ??
        firstStringProp(entry, ['targetId'])
      );
    })
    .filter((id): id is string => Boolean(id));
}

/**
 * A viewer's block/restrict lists, as threaded into `HydrationOptions` (and
 * `resolveViewerPrivacyAndGraph`'s return) so every caller retyping this shape
 * retypes the SAME one.
 */
export interface ViewerPrivacyContext {
  blockedIds: readonly string[];
  restrictedIds: readonly string[];
}

/** A viewer's follow graph, threaded the same way — see {@link ViewerPrivacyContext}. */
export interface ViewerGraphContext {
  followingIds: string[];
  followerIds: string[];
}

export interface ViewerRelationsContext {
  viewerPrivacy: ViewerPrivacyContext;
  viewerGraph: ViewerGraphContext;
}

/**
 * Resolve a viewer's block/restrict list AND follow graph in ONE round trip
 * pair, for a caller that hydrates posts without a feed request's context to
 * thread through.
 *
 * `buildViewerContext`'s (`services/posts/postHydration/viewerContext.ts`) unthreaded fallback resolves
 * these as two SEPARATE sequential round trips — blocked+restricted, THEN
 * following+followers — because each half predates the other's threading
 * support. Nothing in the second half depends on the first, so a caller that
 * needs both (post detail, feed-item detail) can fetch all 4 here concurrently
 * and thread the result in as `viewerPrivacy`/`viewerGraph`, paying for one
 * round trip instead of two.
 *
 * Preserves `buildViewerContext`'s exact fail-open/fail-closed split: blocked/
 * restricted PROPAGATE (`getBlockedUserIds`/`getRestrictedUserIds` throw and
 * must not be swallowed — see `OxyPrivacyUnavailableError`), while a
 * follow-graph fetch failure soft-fails to an empty list, exactly as today.
 *
 * All four are answered by ONE read of the per-viewer relations cache.
 *
 * @param viewerId - the authenticated viewer; `undefined` resolves to `undefined`
 * @param client - per-request scoped Oxy client. Without one the privacy half
 *   cannot be resolved, so the call fails closed before reading anything.
 */
export async function resolveViewerPrivacyAndGraph(
  viewerId: string | undefined,
  client: OxyClient | undefined,
): Promise<ViewerRelationsContext | undefined> {
  if (!viewerId) return undefined;
  if (!client) {
    throw new OxyPrivacyUnavailableError('blocked', { code: 'MISSING_PRIVACY_CLIENT' });
  }

  // All four lists through ONE cache read: each list is still computed, served
  // stale or fails on its own, exactly as `cachedRelation` would serve it.
  const [blocked, restricted, following, followers] = viewerRelationsCache
    .getOrComputeEach<string[]>([
      {
        key: viewerRelationKey('blocked', viewerId),
        compute: () => readPrivacyList(() => client.privacy.blocked(), 'blocked'),
      },
      {
        key: viewerRelationKey('restricted', viewerId),
        compute: () => readPrivacyList(() => client.privacy.restricted(), 'restricted'),
      },
      {
        key: viewerRelationKey('following', viewerId),
        compute: async () => extractFollowingIds(await client.follows.following(viewerId)),
      },
      {
        key: viewerRelationKey('followers', viewerId),
        compute: async () => fetchFollowerIds(client, viewerId),
      },
    ])
    // A fresh array per caller, as `cachedRelation` hands out.
    .map((read) => read.then((ids) => [...ids]));
  const [blockedIds, restrictedIds, followingIds, followerIds] = await Promise.all([
    blocked,
    restricted,
    following.catch((error: unknown) => {
      logger.warn('[OxyPrivacy] follows.following failed:', error);
      return [];
    }),
    followers.catch((error: unknown) => {
      logger.warn('[OxyPrivacy] follows.followers failed:', error);
      return [];
    }),
  ]);

  return {
    viewerPrivacy: { blockedIds, restrictedIds },
    viewerGraph: { followingIds, followerIds },
  };
}

/**
 * Fetch the viewer's following list once and expose it as a Set for batched
 * access checks within a single request path.
 * @param viewerId - The user checking access
 * @param client - Optional per-request OxyServices instance
 * @returns Set of user IDs followed by the viewer
 */
export async function getFollowingIdSet(
  viewerId: string,
  client?: OxyClient,
): Promise<Set<string>> {
  try {
    // A per-request, viewer-scoped `client` is preferred. When absent, fall back
    // to the service-authed Oxy client — NOT the process-wide request-auth
    // client (unauthenticated, reserved for validating incoming request
    // tokens), which would resolve an empty following list and wrongly deny
    // access to private/followers-only content.
    const c = client || getServiceOxyClient();
    return new Set(await getFollowingIds(viewerId, c));
  } catch (error) {
    logger.error('Error fetching following list for access check:', error);
    return new Set(); // On error, deny access for privacy
  }
}

/**
 * Check if a user is following another user
 * @param viewerId - The user checking access
 * @param targetUserId - The user being checked
 * @param client - Optional per-request OxyServices instance
 * @returns true if viewer follows target, false otherwise
 */
export async function checkFollowAccess(
  viewerId: string,
  targetUserId: string,
  client?: OxyClient,
): Promise<boolean> {
  const followingIds = await getFollowingIdSet(viewerId, client);
  return followingIds.has(targetUserId);
}

/**
 * Check if a profile requires access check (private or followers_only)
 */
export function requiresAccessCheck(profileVisibility: string | undefined): boolean {
  return (
    profileVisibility === ProfileVisibility.PRIVATE ||
    profileVisibility === ProfileVisibility.FOLLOWERS_ONLY
  );
}

/**
 * Whether a viewer may read a profile's DESIGN surface — banner, appearance,
 * customization, pinned profile media.
 *
 * This is the ONE access rule behind every profile-design response. Both
 * `GET /profile/design/:userId` and `GET /profile/settings/:userId` serve that
 * same DTO, so both must call this: when only the design route gated it, a
 * private profile's banner and appearance stayed readable through the settings
 * route by any authenticated account.
 *
 * The owner always has access; a public profile is open to everyone, anonymous
 * viewers included; a private or followers-only profile requires an
 * authenticated viewer who follows the owner.
 *
 * @param targetUserId - The profile being read
 * @param viewerUserId - The viewer, or undefined when unauthenticated
 * @param profileVisibility - The target's `privacy.profileVisibility`
 * @param client - Optional per-request OxyServices instance
 */
export async function canViewProfileDesign(
  targetUserId: string,
  viewerUserId: string | undefined,
  profileVisibility: string | undefined,
  client?: OxyClient,
): Promise<boolean> {
  if (viewerUserId && viewerUserId === targetUserId) return true;
  if (!requiresAccessCheck(profileVisibility)) return true;
  if (!viewerUserId) return false;
  return checkFollowAccess(viewerUserId, targetUserId, client);
}
