/**
 * External media embed preferences, for TS: a facade over
 * `Sources/MentionSettings/ExternalEmbedsStore.bloom`'s `ExternalEmbedsStore.shared`, the store
 * the consent dialog, the settings page and Android read directly. The viewer's per-provider
 * tri-state preference (`'show' | 'hide' | undefined`) for inline external players, its
 * generation guard and its optimistic save live there; this file gives it the app's storage (a
 * per-viewer AsyncStorage cache, so the choice survives cold boots and draws before the network
 * answers) and the shared viewer settings read and save (`lib/viewerSettings`).
 *
 * Mirrors the hydrate-on-auth pattern of {@link useServerAppearanceSync}: the cache is always
 * read; the authoritative server value is fetched only once the private API is usable.
 */

import { useEffect } from 'react';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { useAuth } from '@oxy.so/services/ui/client';
import { createLogger } from '@oxy.so/core/logger';
import type {
  EmbedPlayerSource,
  ExternalEmbedPref,
  ExternalEmbedsSettings,
} from '@mention/shared-types';
import {
  ExternalEmbedsStore$$shared as store,
  ExternalEmbedsStore$hydrate,
  ExternalEmbedsStore$resetViewerState,
  ExternalEmbedsStore$setManyPrefs,
  ExternalEmbedsStore$setPref,
} from '@/Sources/MentionSettings/ExternalEmbedsStore.bloom';
import { observableStore } from '@/lib/observableStore';
import { viewerCacheId, viewerStorageKey, type ViewerId } from '@/lib/viewerQueryKeys';
import { createKeyedAsyncQueue } from '@/lib/keyedAsyncQueue';
import { fetchViewerSettings, saveViewerSettings } from '@/lib/viewerSettings';

const logger = createLogger('externalEmbedsStore');

const CACHE_KEY = '@mention_external_embeds:v2';
const LEGACY_CACHE_KEY = '@mention_external_embeds';

const enqueueExternalEmbedsStorage = createKeyedAsyncQueue();

interface ExternalEmbedsState {
  prefs: ExternalEmbedsSettings;
  /** True once the first hydrate (cache + optional server fetch) has settled. */
  hydrated: boolean;
  /**
   * Load cached prefs, then — when `canFetch` — overlay the authoritative
   * server value. Safe to call repeatedly; the latest server value wins.
   */
  hydrate: (canFetch: boolean, viewerId?: ViewerId) => Promise<void>;
  /** Optimistically persist a single provider's preference (with rollback). */
  setPref: (source: EmbedPlayerSource, value: ExternalEmbedPref) => Promise<void>;
  /**
   * Optimistically persist several providers at once in a SINGLE request (with
   * rollback). Used by "Enable external media" so accepting consent doesn't fire
   * one PUT per provider.
   */
  setManyPrefs: (patch: ExternalEmbedsSettings) => Promise<void>;
  /** Clear synchronous state and invalidate all old-viewer async work. */
  resetViewerState: (viewerId?: ViewerId) => void;
}

store.readCache = async (viewerId, current) => {
  const id = viewerCacheId(viewerId);
  const cached = await enqueueExternalEmbedsStorage(id, async () =>
    current() ? AsyncStorage.getItem(viewerStorageKey(CACHE_KEY, id)) : null,
  );
  return cached ? (JSON.parse(cached) as Record<string, string>) : undefined;
};
store.writeCache = (viewerId, prefs, current) => {
  const id = viewerCacheId(viewerId);
  void enqueueExternalEmbedsStorage(id, async () => {
    if (current())
      await AsyncStorage.setItem(viewerStorageKey(CACHE_KEY, id), JSON.stringify(prefs));
  }).catch((error) => {
    logger.debug('Failed to cache external-embed prefs', { error });
  });
};
store.removeCache = (viewerId) => {
  const id = viewerCacheId(viewerId);
  void enqueueExternalEmbedsStorage(id, () =>
    AsyncStorage.removeItem(viewerStorageKey(CACHE_KEY, id)),
  ).catch((error) => {
    logger.debug('Failed to remove external-embed cache', { error });
  });
};
// The shared settings read (`lib/viewerSettings`), not a second request.
store.readServer = async (viewerId) => (await fetchViewerSettings(viewerId)).externalEmbeds;
store.saveServer = async (viewerId, patch) => {
  try {
    await saveViewerSettings(viewerId, { externalEmbeds: patch });
  } catch (error) {
    logger.error('Failed to persist external-embed prefs', error);
    throw error;
  }
};

const actions = {
  hydrate: (canFetch: boolean, viewerId?: ViewerId) => {
    // The unscoped v1 key could contain another account's settings. Never read
    // it; remove it opportunistically during the v2 hydration.
    void AsyncStorage.removeItem(LEGACY_CACHE_KEY).catch(() => {});
    return ExternalEmbedsStore$hydrate(store, canFetch, viewerCacheId(viewerId));
  },
  setPref: (source: EmbedPlayerSource, value: ExternalEmbedPref) =>
    ExternalEmbedsStore$setPref(store, source, value),
  setManyPrefs: (patch: ExternalEmbedsSettings) =>
    ExternalEmbedsStore$setManyPrefs(store, patch as Record<string, string>),
  resetViewerState: (viewerId?: ViewerId) =>
    ExternalEmbedsStore$resetViewerState(store, viewerId ?? undefined),
};

export const useExternalEmbedsStore = observableStore<typeof store, ExternalEmbedsState>(
  store,
  ['prefs', 'hydrated'],
  () => ({
    prefs: store.prefs as ExternalEmbedsSettings,
    hydrated: store.hydrated,
    ...actions,
  }),
);

/**
 * Hydrate the store once on auth resolution. Wired a SINGLE time at the app root
 * (alongside {@link useServerAppearanceSync}); mirrors its gating so the server
 * fetch only fires when the private API is usable, while the cache still loads
 * for anonymous viewers.
 */
export function useHydrateExternalEmbeds(): void {
  const { canUsePrivateApi, isAuthResolved, user } = useAuth();
  const hydrate = useExternalEmbedsStore((state) => state.hydrate);
  const viewerId = user?.id;

  useEffect(() => {
    if (!isAuthResolved) return;
    void hydrate(canUsePrivateApi, viewerId);
  }, [isAuthResolved, canUsePrivateApi, viewerId, hydrate]);
}
