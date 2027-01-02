import type { ProfileLayout } from '@mention/shared-types/profileUrls';
import { trustScoreOf } from '@/utils/trustScore';
import { useCallback, useMemo, useRef } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useUserByUsername } from '@oxy.so/services/ui/client';
import { useAuth } from '@oxy.so/services/ui/client';
import type { AccountCategoryId, AccountKind, OxyServices, User } from '@oxy.so/core';
import type { AvatarCharacter } from '@oxy.so/contracts';
import {
  useAppearanceStore,
  type UserAppearance,
  type ProfileMedia,
} from '@/stores/appearanceStore';
import { MEDIA_VARIANT_BANNER } from '@mention/shared-types/post';
import { normalizeFederatedAcct } from '@mention/shared-types/federation';
import type { Community } from '@/components/Profile/types';
import type { RemoteProfileField, RemoteProfileMove } from '@mention/shared-types/profile';
import { displayNameOrHandle } from '@/utils/displayName';
import { isPublicProfileHandle } from '@/utils/publicProfileHandle';
import { viewerQueryKeys } from '@/lib/viewerQueryKeys';
import { profileAccountFacts } from '@/utils/profileAccountFacts';
import { isNotFoundError } from '@/utils/apiError';
import { isRecord } from '@/utils/isRecord';
import { bootstrapProfileFor } from '@/lib/documentBootstrap';
import { useSupervisionState } from './useSupervisionState';
import { authenticatedClient } from '@/utils/api';

/**
 * The places a profile shows: EVERY saved one, in the order the editor lists them.
 * Oxy's editor ("Places you've been or live") keeps an ordered list and marks none
 * as the main one, so showing only the first would hide what was just saved. A
 * middle dot joins them because a place's own name has commas. The contract leaves
 * the entries untyped, so each is narrowed here.
 */
function locationsLabelOf(profile: User): string | undefined {
  const entries: unknown[] = Array.isArray(profile.locations) ? profile.locations : [];
  const names = entries.flatMap((entry) => {
    const name = isRecord(entry) && typeof entry.name === 'string' ? entry.name.trim() : '';
    return name ? [name] : [];
  });
  return [...new Set(names)].join(' · ') || undefined;
}

const PROFILE_STALE_TIME = 5 * 60 * 1000; // 5 minutes
const PROFILE_GC_TIME = 30 * 60 * 1000; // 30 minutes

export interface ProfileDesign {
  profileLayout?: ProfileLayout;
  displayName: string;
  bannerUrl?: string;
  avatar?: string;
  color?: string;
  /** Pinned Syra profile media — a song XOR a podcast — when the user has set one (and the viewer has access). */
  profileMedia?: ProfileMedia;
}

export interface ProfileData {
  id: string;
  username: string;
  /** The kind governs capabilities. The account's design governs its layout. */
  kind?: AccountKind;
  character?: AvatarCharacter;
  /**
   * What this account IS, as an ORDERED list of category ids — element 0 is the
   * primary. Named here for the same reason as `kind`: it arrives on the Oxy
   * `User` and would otherwise reach renderers as `unknown` through the
   * permissive index signature below, where reading it costs a cast.
   *
   * Absent rather than `[]` when the account has none, and never present at all
   * for a `personal` account: a person has interests, not a sector.
   */
  accountCategories?: AccountCategoryId[];
  name: User['name'];
  bio?: string;
  trustScore?: number;
  avatar?: string;
  color?: string;
  createdAt?: string;
  updatedAt?: string;
  postsCount?: number;
  /** The public Ethos total from the profile design response. */
  ethosTotal?: number;
  highlightsCount?: number;
  hasStories?: boolean;
  boostsCount?: number;
  repliesCount?: number;
  followsYou?: boolean;
  isFederated?: boolean;
  isAgent?: boolean;
  isAutomated?: boolean;
  isFollowing?: boolean;
  instance?: string;
  actorUri?: string;
  followersCount?: number;
  followingCount?: number;
  /** Every saved place, as one line (`User['locations']`); the one text all profile surfaces show. */
  locationsLabel?: string;
  usernameChangeCount?: number;
  connectedVia?: string;
  links?: User['links'];
  linksMetadata?: User['linksMetadata'];
  /** How a person account names its pronouns (structured, from Oxy); `unspecified` shows no row. */
  pronouns?: User['pronouns'];
  /** A federated profile's metadata table, off the profile-design DTO's `remote`. */
  fields?: RemoteProfileField[];
  /** A federated account that approves each follower. */
  locked?: boolean;
  /** A federated account kept in memory of someone who died. */
  memorial?: boolean;
  communities?: Community[];
  federation?: {
    actorUri?: string;
    domain?: string;
  };
  /**
   * Where a federated account moved, when it announced a verified `Move` to
   * another server. Off the profile-design DTO's `remote`, like the counts.
   */
  movedTo?: RemoteProfileMove;
  design: ProfileDesign;
  privacy?: {
    profileVisibility?: 'public' | 'private' | 'followers_only';
    /** `false` when the account opted out of search engines. */
    searchEngineIndexing?: boolean;
    /** `true` when the account lets other people see what it has liked. */
    showLikes?: boolean;
  };
  // ProfileData spreads the full Oxy `User` plus arbitrary backend fields that
  // many consumers read positionally (links, joined date, communities, etc.).
  // Keep this permissive to preserve those existing call sites unchanged.
  [key: string]: unknown;
}

/**
 * Computes profile design values from the Oxy profile + backend customization.
 *
 * `bannerUrl` is the one field that needs resolving: `profileHeaderImage` is a
 * media REFERENCE, and both forms occur in the wild — a bare Oxy file id (what
 * the banner picker and the federated-actor mirror write) and an absolute
 * `cloud.oxy.so` URL (what the public design DTO emits, already carrying the
 * banner variant). Renderers must never guess which one they got, so it goes
 * through the canonical resolver here — the same chokepoint Bloom's
 * `ImageResolver` uses — and every consumer receives a real URL. An
 * unresolvable reference yields `undefined` rather than a bare id: consumers
 * render `bannerUrl` straight into an image source and `<meta og:image>`, where
 * a bare id becomes a same-origin request that silently returns the SPA shell.
 *
 * The variant asked for here is {@link MEDIA_VARIANT_BANNER}, the same one the
 * server attaches, so a bare id and a server-resolved URL produce the SAME
 * string — the edit-screen preview and this banner then share one HTTP cache
 * entry instead of fetching two differently-sized copies of the same image.
 */
function computeDesign(
  profile: User,
  appearance: UserAppearance | null | undefined,
  oxyServices: Pick<OxyServices, 'assets'>,
): ProfileDesign {
  const bannerRef = appearance?.profileHeaderImage;
  const bannerUrl = bannerRef
    ? oxyServices.assets.renderUrl(bannerRef, MEDIA_VARIANT_BANNER)
    : undefined;

  return {
    displayName: displayNameOrHandle(profile.name.displayName, profile.username),
    bannerUrl: bannerUrl?.startsWith('http') ? bannerUrl : undefined,
    avatar: profile.avatar ?? undefined,
    color: profile.color ?? undefined,
    // The public design DTO normalizes "no media" to `null`/absent.
    profileMedia: appearance?.profileMedia ?? undefined,
    profileLayout: appearance?.profileLayout ?? undefined,
  };
}

/**
 * A federated profile by handle, through Mention's backend
 * (`GET /profile/by-handle`): Mention asks Oxy server-to-server, under its own
 * instance policy and a shared cache, instead of the browser starting Oxy's
 * discovery (`api.oxy.so/profiles/resolve`) for every profile page. `null` is
 * every way of having nothing to show; an Oxy outage is a thrown 503, retryable.
 */
async function fetchProfileByHandle(handle: string, fresh = false): Promise<User | null> {
  // `fresh` only on the reader's explicit refresh: the backend then asks Oxy
  // now instead of answering from its shared cache.
  const response = await authenticatedClient.get<{ profile: User | null }>('/profile/by-handle', {
    params: fresh ? { handle, fresh: '1' } : { handle },
  });
  return response.data?.profile ?? null;
}

/**
 * Unified hook for profile data. Combines:
 * - The Oxy profile (the SDK's `User`, the actor cache of the signed-in account).
 * - The SESSION, when the handle asked for is the viewer's own: an account the
 *   app is already holding is never worth a skeleton (see `sessionProfile`).
 * - Appearance/customization settings (HTTP-backed appearance store, works web + native).
 * - Federation data (federated handles resolved server-side via WebFinger).
 *
 * Local handles (`username`) resolve via the SDK's `useUserByUsername`.
 * Federated handles (`user@domain`) resolve through Mention's backend
 * (`GET /profile/by-handle`, which asks Oxy server-to-server),
 * which performs WebFinger discovery and returns `User | null` (never throws).
 */
export function useProfileData(username?: string): {
  data: ProfileData | null;
  loading: boolean;
  /** Identity can arrive before the saved layout that determines tab availability. */
  layoutPending: boolean;
  /** Nothing to show: the profile does not exist, or the lookup failed. */
  error: boolean;
  /**
   * The lookup answered definitively that there is no such profile (a 404, or a
   * federated handle WebFinger could not resolve). `error` without `notFound`
   * is a failure worth retrying, not a missing account.
   */
  notFound: boolean;
  /** Refetches every remote payload that contributes to the profile chrome. */
  refresh: () => Promise<void>;
} {
  const { oxyServices, user, canUsePrivateApi } = useAuth();
  const viewerId = user?.id ?? '';
  const supervision = useSupervisionState();
  const allowUnrated = supervision.ready && !supervision.supervised;
  // The full profile is READ while supervision is still resolving, so the two
  // requests leave together; it is only SHOWN once supervision allows it
  // (`profileData` below is null until then). The server re-checks the viewer
  // on every read. A supervised viewer reads the minimal profile instead.
  const readUnrated = !supervision.supervised;

  const handle = username ?? '';
  const isFederated = handle.includes('@');

  /**
   * The viewer's OWN account, when the handle asked for is theirs.
   *
   * The session is already holding it. `/you` names the account `useAuth()`
   * hands back a whole `User` for, and so do edit-profile, settings and the two
   * OAuth screens — for all five, fetching it is a round-trip spent arriving
   * back at a value in memory.
   *
   * It matters because the entry that fetch fills is the page's ONLY source of
   * truth, and it is scoped BOTH by viewer and by handle: it holds nothing on a
   * fresh process, after an account switch (which clears the whole client), or
   * once a gap longer than the 30-minute `gcTime` has collected it. An entry
   * holding nothing is `isPending`, and `isPending` is what puts the full-page
   * skeleton on screen — so a reader returning to their own profile could be
   * shown an avatar placeholder and grey name bars for an account the app could
   * have painted synchronously.
   *
   * A FLOOR, never a ceiling: the fetched profile is preferred the instant it
   * exists, so the authoritative copy — with `_count`, `createdAt` and the rest
   * the session `User` may not carry — still replaces this one as soon as it
   * lands, and `refetchOnMount` still runs.
   *
   * It cannot invent a profile: `null` unless a resolved session names this
   * exact handle, so a signed-out or still-resolving viewer sees exactly what
   * they saw before.
   */
  const normalizedHandle = handle.trim().toLowerCase();
  const sessionProfile =
    normalizedHandle.length > 0 && user?.username?.trim().toLowerCase() === normalizedHandle
      ? user
      : null;

  /**
   * The public profile the server resolved for THIS document, when the page was
   * loaded on this handle (web only). The same kind of floor as the session copy
   * above: it lets the profile's own reads — design, pinned post, the feed —
   * start with the route instead of one Oxy round-trip later, and the fetched
   * copy replaces it as soon as it lands. It is the anonymous public payload, so
   * nothing viewer-relative (`relationship`) is ever read from it.
   */
  const documentProfile = handle ? bootstrapProfileFor(handle) : null;

  // Local profiles — SDK hook, a view of the account's `User`.
  const localQuery = useUserByUsername(!readUnrated || isFederated ? null : handle || null);
  const minimalQuery = useQuery({
    queryKey: viewerQueryKeys.minimalProfile(viewerId, normalizedHandle),
    queryFn: async () => {
      const response = await oxyServices.safety.people({ query: normalizedHandle });
      return (
        response.items.find((person) => person.username?.toLowerCase() === normalizedHandle) ?? null
      );
    },
    enabled:
      supervision.ready &&
      supervision.supervised &&
      !sessionProfile &&
      !isFederated &&
      normalizedHandle.length >= 2 &&
      normalizedHandle.length <= 100,
    staleTime: 0,
    gcTime: 0,
    retry: false,
  });

  // Federated profiles — server-side WebFinger resolution.
  //
  // `viewerId` is part of the key because an authenticated profile fetch embeds
  // the viewer-relative `relationship` (`followsYou`), while an anonymous
  // cold-boot fetch omits it. Without the viewer in the key, react-query would
  // freeze the first anonymous copy and never refetch when the session lands
  // ~5-25s later, so the "Follows you" tag would flash then vanish forever. (The
  // local path gets the same separation from its store: one per account.)
  //
  // Keyed by the account's one spelling, so `/@Alice@Host` and `/@alice@host`
  // are one entry. A miss is never fresh: an account discovered a moment later
  // must not stay "not found" here for the stale window.
  const federatedHandle = normalizeFederatedAcct(handle) ?? handle;
  // Set by `refresh` for the next federated read only, so a pull to refresh
  // reaches Oxy while ordinary opens keep the backend's shared cache.
  const freshNextRead = useRef(false);
  const federatedQuery = useQuery<User | null>({
    queryKey: viewerQueryKeys.federatedProfile(viewerId, federatedHandle),
    queryFn: () => {
      const fresh = freshNextRead.current;
      freshNextRead.current = false;
      return fetchProfileByHandle(federatedHandle, fresh);
    },
    enabled: readUnrated && isFederated && handle.length > 0,
    staleTime: (query) => (query.state.data ? PROFILE_STALE_TIME : 0),
    gcTime: PROFILE_GC_TIME,
  });

  // Oxy's canonical username and proven network aliases are public routes.
  // Shared-contract validation rejects transport-only and incomplete identity data.
  const federatedProfile =
    federatedQuery.data &&
    isPublicProfileHandle(handle, federatedQuery.data.username, federatedQuery.data)
      ? federatedQuery.data
      : null;

  // The SDK finds a handle's record by the username the record carries. Oxy can
  // answer under another one (a merged account resolves to the account it was
  // merged into), and that answer is held but never found: read it directly.
  const unmatched =
    !isFederated && localQuery.status === 'success' && localQuery.value === undefined;
  const unmatchedQuery = useQuery<User>({
    queryKey: viewerQueryKeys.renamedProfile(viewerId, normalizedHandle),
    queryFn: () => oxyServices.users.byUsername(normalizedHandle),
    enabled: readUnrated && unmatched && normalizedHandle.length > 0,
    staleTime: PROFILE_STALE_TIME,
    gcTime: PROFILE_GC_TIME,
  });
  const localProfile = unmatched ? unmatchedQuery.data : localQuery.value;

  const profile =
    (isFederated ? federatedProfile : localProfile) ?? sessionProfile ?? documentProfile;
  // Pending is "nothing to show yet": a read skipped for now, one on its way,
  // and a retry of one that has only ever failed.
  const localRetrying = localQuery.value === undefined && localQuery.isFetching;
  const localPending = unmatched
    ? unmatchedQuery.isPending
    : localQuery.value === undefined &&
      localQuery.status !== 'success' &&
      (localQuery.status !== 'error' || localRetrying);
  const isPending = isFederated ? federatedQuery.isPending : localPending;
  const localError = unmatched
    ? unmatchedQuery.isError
    : localQuery.status === 'error' && !localRetrying;
  const isError = isFederated ? federatedQuery.isError : localError;
  const localFailure = unmatched ? unmatchedQuery.error : localQuery.error;
  const queryError = isFederated ? federatedQuery.error : localFailure;

  // Appearance/customization (privacy, cover image, post count, color overrides).
  // Driven by React Query so it dedupes and avoids a manual effect — React Query
  // is the single authority for the foreign-profile design payload (the store's
  // `loadForUser` is now a plain fetcher and holds no per-user cache).
  //
  // `viewerId` is part of the query key because the appearance payload is
  // privacy-gated: a private / followers-only profile returns full design data
  // only to a follower and minimal data otherwise, so the same owner resolves to
  // different payloads per viewer. On cold boot the viewer's session resolves
  // ~5s after mount, so without the viewer in the key the gated data would stay
  // frozen at its anonymous value. The profile/federated queries above stay
  // viewer-independent, so public profile viewing is unaffected.
  const userId = profile?.id ?? '';
  const loadForUser = useAppearanceStore((state) => state.loadForUser);
  const appearanceQuery = useQuery<UserAppearance | null>({
    queryKey: viewerQueryKeys.appearanceForUser(viewerId, userId),
    queryFn: () =>
      canUsePrivateApi && viewerId === userId ? loadForUser(userId, true) : loadForUser(userId),
    enabled: readUnrated && userId.length > 0,
    staleTime: PROFILE_STALE_TIME,
    gcTime: PROFILE_GC_TIME,
  });
  const appearance = appearanceQuery.data ?? null;

  const refresh = useCallback(async () => {
    if (!allowUnrated) {
      if (!sessionProfile && !isFederated) await minimalQuery.refetch();
      return;
    }
    const localRequest = unmatched ? unmatchedQuery.refetch() : localQuery.refresh();
    if (isFederated) freshNextRead.current = true;
    const profileRequest = isFederated ? federatedQuery.refetch() : localRequest;
    await Promise.all([profileRequest, ...(userId ? [appearanceQuery.refetch()] : [])]);
  }, [
    appearanceQuery,
    federatedQuery,
    isFederated,
    localQuery,
    unmatched,
    unmatchedQuery,
    userId,
    allowUnrated,
    sessionProfile,
    minimalQuery,
  ]);

  const profileData = useMemo<ProfileData | null>(() => {
    if (!supervision.ready) return null;
    if (!allowUnrated) {
      const minimal = sessionProfile
        ? {
            accountId: sessionProfile.id,
            username: sessionProfile.username,
            displayName: sessionProfile.name?.displayName,
          }
        : minimalQuery.isFetchedAfterMount && !minimalQuery.isError
          ? minimalQuery.data
          : null;
      if (!minimal) return null;
      return {
        id: minimal.accountId,
        username: minimal.username || '',
        name: { displayName: minimal.displayName || '' },
        design: {
          displayName: displayNameOrHandle(minimal.displayName || '', minimal.username || ''),
        },
      };
    }
    if (!profile) return null;

    const design = computeDesign(profile, appearance, oxyServices);
    const federation = profile.federation;
    const isFederatedProfile = Boolean(profile.isFederated || profile.type === 'federated');
    const { createdAt, followersCount, followingCount } = profileAccountFacts(
      profile,
      isFederatedProfile,
      appearance?.remote,
    );
    const communities = Array.isArray(profile.communities)
      ? profile.communities.flatMap((entry): Community[] => {
          if (
            entry &&
            typeof entry === 'object' &&
            typeof (entry as { name?: unknown }).name === 'string'
          ) {
            const c = entry as {
              id?: string;
              name: string;
              description?: string;
              icon?: string;
              memberCount?: number;
            };
            return [
              {
                id: c.id,
                name: c.name,
                description: c.description,
                icon: c.icon,
                memberCount: c.memberCount,
              },
            ];
          }
          return [];
        })
      : undefined;

    return {
      ...profile,
      id: profile.id || '',
      kind: profile.kind,
      communities,
      username: profile.username || '',
      locationsLabel: locationsLabelOf(profile),
      avatar: profile.avatar ?? undefined,
      color: profile.color ?? undefined,
      // A federated account's own total, when its origin reports one: Mention's
      // count holds only the posts it imported.
      postsCount:
        (isFederatedProfile ? appearance?.remote?.postsCount : undefined) ?? appearance?.postsCount,
      boostsCount: appearance?.boostsCount,
      repliesCount: appearance?.repliesCount,
      ethosTotal: appearance?.ethosTotal,
      highlightsCount: appearance?.highlightsCount,
      hasStories: appearance?.hasStories,
      trustScore: isFederatedProfile ? undefined : trustScoreOf(profile),
      // "Follows you" now rides the Oxy profile fetch: `relationship` is populated
      // on authenticated single-profile fetches (absent for anon/self/bulk), so
      // `undefined` means "unknown", not "does not follow". No extra call and no
      // Mention-side computation — Oxy owns the follow graph.
      followsYou: profile.relationship?.followsYou,
      // Authoritative follow-button seed from the SAME authenticated fetch. The
      // app-root `getViewerGraph` seed is capped at 5000 follows and can lag on
      // cold boot, so a viewer who follows >5000 (or is mid-restore) would flash a
      // wrong "Follow" without this. `undefined` ⇒ unknown; the button then falls
      // back to the follow-store seed.
      isFollowing: profile.relationship?.isFollowing,
      isFederated: isFederatedProfile,
      actorUri:
        (typeof profile.actorUri === 'string' ? profile.actorUri : undefined) ??
        federation?.actorUri,
      instance: profile.instance ?? federation?.domain,
      createdAt,
      followersCount,
      followingCount,
      movedTo: isFederatedProfile ? appearance?.remote?.movedTo : undefined,
      fields: isFederatedProfile ? appearance?.remote?.fields : undefined,
      locked: isFederatedProfile && appearance?.remote?.locked === true,
      memorial: isFederatedProfile && appearance?.remote?.memorial === true,
      design,
      privacy: appearance?.privacy,
    };
  }, [
    profile,
    appearance,
    oxyServices,
    supervision.ready,
    allowUnrated,
    sessionProfile,
    minimalQuery.data,
    minimalQuery.isFetchedAfterMount,
    minimalQuery.isError,
  ]);

  // Loading only while there is NOTHING TO SHOW — a query that has not answered
  // AND no session copy standing in for it. Readers render a full-page skeleton
  // on this, so it must mean "empty", not "fetching": a profile already on
  // screen refreshes underneath itself rather than collapsing back to
  // placeholders. Not-found (resolved with no data) surfaces as an error so the
  // UI can show its empty state instead of an indefinite skeleton.
  if (supervision.ready && supervision.supervised) {
    const supported =
      !isFederated && normalizedHandle.length >= 2 && normalizedHandle.length <= 100;
    const loading = !sessionProfile && supported && minimalQuery.isPending;
    const error = !loading && !profileData;
    return {
      data: profileData,
      loading,
      layoutPending: false,
      error,
      notFound: error && !minimalQuery.isError,
      refresh,
    };
  }
  const loading =
    (!supervision.ready && !supervision.isError) || (Boolean(handle) && isPending && !profile);
  const error = supervision.isError || isError || (Boolean(handle) && !isPending && !profile);
  const notFound = error && !profile && (!isError || isNotFoundError(queryError));

  return {
    data: profileData,
    loading,
    layoutPending: Boolean(userId && !isFederated && appearanceQuery.isPending),
    error,
    notFound,
    refresh,
  };
}
