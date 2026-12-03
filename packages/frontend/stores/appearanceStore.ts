import {
  AppearanceStore$$shared as store,
  AppearanceStore$currentEpoch,
  AppearanceStore$hold,
  AppearanceStore$loadMySettings,
  AppearanceStore$reset,
  AppearanceStore$resetViewerState,
} from '@/Sources/MentionSettings/AppearanceStore.bloom';
import type { UserAppearance as BloomUserAppearance } from '@/Sources/MentionSettings/UserAppearance.bloom';
import { observableStore } from '@/lib/observableStore';
import { api, publicApi, isUnauthorizedError } from '@/utils/api';
import { queryClient } from '@/lib/queryClient';
import type { ThemeMode } from '@oxy.so/bloom/theme';
import { viewerQueryKeys } from '@/lib/viewerQueryKeys';
import { fetchViewerSettings } from '@/lib/viewerSettings';
import type { RemoteProfileStats } from '@mention/shared-types/profile';

function unwrapApiData<T>(value: T | { data: T } | null | undefined): T | null {
  if (value === null || value === undefined) {
    return null;
  }

  if (typeof value === 'object' && value !== null) {
    const record = value as Record<string, unknown>;
    if ('data' in record) {
      const inner = record.data as T | null | undefined;
      return inner ?? null;
    }
  }

  return value as T;
}

/**
 * How much of a post's body text shows before truncating with a "read more"
 * link in feeds. Mention-only display preference; `all` disables in-feed
 * truncation. Maps to `previewChars` in `PostContentText`.
 */
export type PostTextExpand = 'default' | 'more' | 'muchMore' | 'all';

/** Behavior when tapping a truncated post's "Read more" link. */
export type PostReadMoreAction = 'openPost' | 'expandInline';

export interface AppearanceSettings {
  themeMode: ThemeMode;
  postTextExpand?: PostTextExpand;
  postReadMoreAction?: PostReadMoreAction;
  collapseLongBio?: boolean;
  goldReputationCheck?: boolean;
}

/**
 * A Syra track pinned to the profile (Instagram-style "profile song"). The
 * metadata is denormalized and preview-verified server-side at save time, so the
 * public profile-design payload carries it ready to render and play as-is.
 */
export interface ProfileSongMedia {
  type: 'song';
  syraTrackId: string;
  title: string;
  artist: string;
  artworkUrl?: string;
  previewUrl: string;
  startSec: number;
  durationSec?: number;
}

/**
 * A Syra podcast show pinned to the profile (Threads-style card). Resolved and
 * denormalized server-side at save time; `showUrl` opens the show in Syra.
 */
export interface ProfilePodcastMedia {
  type: 'podcast';
  syraPodcastId: string;
  title: string;
  author?: string;
  artworkUrl?: string;
  showUrl: string;
}

/**
 * A profile's pinned media — a Syra song OR a Syra podcast show, never both. The
 * single `profileMedia` field makes the two kinds structurally exclusive: setting
 * one replaces the other.
 */
export type ProfileMedia = ProfileSongMedia | ProfilePodcastMedia;

/**
 * The untrusted reference the owner submits when pinning media. The server
 * resolves canonical metadata + preview/show URLs from the Syra catalog (and
 * clamps `startSec` for songs), so the client only sends the catalog id (and the
 * chosen start offset for a song). Setting one kind replaces the other.
 */
export type ProfileMediaInput =
  | { type: 'song'; syraTrackId: string; startSec: number }
  | { type: 'podcast'; syraPodcastId: string };

export interface UserAppearance {
  oxyUserId: string;
  postsCount?: number;
  boostsCount?: number;
  repliesCount?: number;
  /** Oxy's public reputation total, served with the counts; absent when there is none yet. */
  reputationTotal?: number;
  appearance: AppearanceSettings;
  profileHeaderImage?: string;
  /**
   * Pinned profile media (song XOR podcast). The public profile-design DTO
   * exposes it as a top-level field (denormalized server-side); `null`/absent
   * means the user has not set one.
   */
  profileMedia?: ProfileMedia | null;
  privacy?: {
    profileVisibility?: 'public' | 'private' | 'followers_only';
    /** `false` when the account opted out of search engines. */
    searchEngineIndexing?: boolean;
  };
  interests?: {
    tags?: string[];
  };
  /**
   * A federated account's origin-reported totals and join date, each absent
   * when unknown. Never present for a local account.
   */
  remote?: RemoteProfileStats;
  createdAt?: string;
  updatedAt?: string;
}

export interface UserAppearanceUpdate {
  appearance?: Partial<AppearanceSettings>;
  profileHeaderImage?: string | null;
  /** `ProfileMediaInput` to pin/replace the media, or `null` to remove it. */
  profileMedia?: ProfileMediaInput | null;
  interests?: UserAppearance['interests'];
}

/**
 * Paint the caller's own edit straight onto the cached settings, so the surface
 * that issued it re-renders on the tap instead of after the round trip. Only the
 * fields the server stores VERBATIM are echoed:
 *
 * - `profileHeaderImage` — stored as sent (trimmed); `''`/`null` clears it.
 * - `appearance` — plain scalars.
 *
 * `profileMedia` and `interests` are deliberately absent. A pinned song/podcast
 * is submitted as a bare catalog reference and the server resolves the canonical
 * title/artist/artwork before storing it, so there is nothing truthful to echo —
 * those surfaces keep waiting for the authoritative response.
 *
 * Pure, and never mutates `current`: the caller keeps the pre-edit object as the
 * rollback value for a failed save.
 */
function withOptimisticSettings(
  current: UserAppearance,
  partial: UserAppearanceUpdate,
): UserAppearance {
  const next: UserAppearance = { ...current };

  if (Object.hasOwn(partial, 'profileHeaderImage')) {
    const ref = partial.profileHeaderImage?.trim();
    next.profileHeaderImage = ref ? ref : undefined;
  }
  if (partial.appearance) {
    next.appearance = { ...current.appearance, ...partial.appearance };
  }

  return next;
}

type DesignSnapshot = [readonly unknown[], UserAppearance | null | undefined];

/** Paint an own edit onto every cached copy of the owner's profile design. */
function paintOwnDesign(ownerId: string, partial: UserAppearanceUpdate): DesignSnapshot[] {
  const snapshots = queryClient.getQueriesData<UserAppearance | null>({
    predicate: (query) => viewerQueryKeys.isAppearanceForUser(query.queryKey, ownerId),
  });
  for (const [key, design] of snapshots) {
    if (design) queryClient.setQueryData(key, withOptimisticSettings(design, partial));
  }
  return snapshots;
}

function restoreOwnDesign(snapshots: readonly DesignSnapshot[]): void {
  for (const [key, design] of snapshots) queryClient.setQueryData(key, design);
}

interface AppearanceState {
  mySettings: UserAppearance | null;
  loading: boolean;
  error: string | null;
  /**
   * Load the viewer's own settings. Without an id, reloads for the viewer it
   * last loaded (a non-React caller that cannot name the session).
   */
  loadMySettings: (viewerId?: string) => Promise<void>;
  /**
   * Fetch a user's public profile-design payload. A plain fetcher: the caller
   * (`useProfileData`) owns caching through React Query, which is the single
   * authority for foreign-profile design. Returns `null` on empty/failure.
   */
  loadForUser: (userId: string) => Promise<UserAppearance | null>;
  updateMySettings: (partial: UserAppearanceUpdate) => Promise<UserAppearance | null>;
  reset: () => void;
  resetViewerState: () => void;
}

/*
 * The viewer's settings, for TS: a facade over `Sources/MentionSettings/AppearanceStore.bloom`'s
 * `AppearanceStore.shared`, the store `.bloom` readers (the profile's bio, the settings pages) and
 * Android read directly. Its reads, epoch and resets live there; the save (`updateMySettings`)
 * stays here until `QueryCache.update(where:)` paints the profile's cached design from `.bloom`.
 */

// The shared settings read (`lib/viewerSettings`): the embed store and the settings pages ask
// the same cached question at boot. `{}` is "no document yet".
store.reader = async (viewerId: string) => {
  const doc = await fetchViewerSettings(viewerId);
  return doc.oxyUserId ? (doc as unknown as BloomUserAppearance) : undefined;
};
store.isUnauthorized = (error: unknown) => isUnauthorizedError(error);

const asBloom = (settings: UserAppearance | null) =>
  (settings ?? undefined) as unknown as BloomUserAppearance | undefined;

/** Holds a save's state when no reset came since `epoch`. */
function hold(
  epoch: number,
  settings: UserAppearance | null,
  loading: boolean,
  error: string | null,
): void {
  AppearanceStore$hold(store, asBloom(settings), loading, error ?? undefined, epoch);
}

const actions = {
  loadMySettings: (viewerId?: string) => AppearanceStore$loadMySettings(store, viewerId),

  async loadForUser(userId: string) {
    if (!userId) return null;

    try {
      const res = await publicApi.get<UserAppearance>(`profile/design/${userId}`);
      return unwrapApiData<UserAppearance>(res.data) ?? null;
    } catch {
      return null;
    }
  },

  async updateMySettings(partial: UserAppearanceUpdate) {
    const operationEpoch = AppearanceStore$currentEpoch(store);
    // Pre-edit snapshot: the rollback target if the save fails. Captured before
    // the optimistic paint below so a failure lands back on what is actually
    // stored rather than on the value the picker painted.
    const previousSettings = useAppearanceStore.getState().mySettings;
    // The viewer's own profile reads the SAME fields through React Query
    // (`useProfileData`), so the edit is painted there too: the banner changes
    // on the profile behind the settings sheet at the tap, not after the PUT
    // and a refetch.
    const ownDesign = previousSettings?.oxyUserId
      ? paintOwnDesign(previousSettings.oxyUserId, partial)
      : [];
    try {
      hold(
        operationEpoch,
        previousSettings ? withOptimisticSettings(previousSettings, partial) : null,
        true,
        null,
      );

      const payload: UserAppearanceUpdate = {
        ...(partial.appearance && { appearance: partial.appearance }),
        ...(Object.hasOwn(partial, 'profileHeaderImage') && {
          profileHeaderImage: partial.profileHeaderImage,
        }),
        // `profileMedia` accepts `null` (remove), so gate on key presence rather
        // than truthiness. The server resolves canonical metadata + URLs and
        // returns the denormalized media on the design DTO (refetched via the
        // appearance-query invalidation below — we don't read it off this PUT).
        ...(Object.hasOwn(partial, 'profileMedia') && {
          profileMedia: partial.profileMedia,
        }),
        ...(partial.interests && {
          interests: partial.interests,
        }),
      };

      const res = await api.put<UserAppearance>('profile/settings', payload);
      if (AppearanceStore$currentEpoch(store) !== operationEpoch) return null;
      const doc = unwrapApiData<UserAppearance>(res.data);

      if (doc) {
        hold(operationEpoch, doc, false, null);
        // The PUT answers with the whole saved document: it is the shared
        // settings cache's new value too.
        if (doc.oxyUserId) {
          queryClient.setQueryData(viewerQueryKeys.settings(doc.oxyUserId), doc);
        }

        // `useProfileData` reads this same appearance payload through React Query
        // (`['viewer', <viewerId>, 'appearance', 'user', <userId>]`). The paint
        // above covers the fields echoed verbatim; refetch every viewer variant
        // for this owner so server-resolved fields (pinned media) land too.
        if (doc.oxyUserId) {
          queryClient.invalidateQueries({
            predicate: (query) =>
              viewerQueryKeys.isAppearanceForUser(query.queryKey, doc.oxyUserId),
          });
        }

        return doc;
      }

      // Saved, but the server returned no document: the optimistic paint has
      // nothing authoritative behind it, so drop back to the stored value.
      restoreOwnDesign(ownDesign);
      hold(operationEpoch, previousSettings, false, null);
      return null;
    } catch (e: unknown) {
      // The epoch guard comes first: on a viewer switch `previousSettings` holds
      // the PREVIOUS account's settings, and restoring it would leak them into
      // the new session.
      if (AppearanceStore$currentEpoch(store) !== operationEpoch) return null;
      const message = e instanceof Error ? e.message : 'Failed to update settings';
      restoreOwnDesign(ownDesign);
      hold(operationEpoch, previousSettings, false, message);
      return null;
    }
  },

  reset: () => AppearanceStore$reset(store),
  resetViewerState: () => AppearanceStore$resetViewerState(store),
};

export const useAppearanceStore = observableStore<typeof store, AppearanceState>(
  store,
  ['mySettings', 'loading', 'error'],
  () => ({
    mySettings: (store.mySettings ?? null) as unknown as UserAppearance | null,
    loading: store.loading,
    error: store.error ?? null,
    ...actions,
  }),
);
