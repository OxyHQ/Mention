import { useCallback, useSyncExternalStore } from 'react';
import {
  LivePresenceStore$addReader,
  LivePresenceStore$removeReader,
  LivePresenceStore$reset,
  LivePresenceStore$roomId,
  LivePresenceStore$setRooms,
  LivePresenceStore$$shared as store,
} from '@/Sources/MentionLive/LivePresenceStore.bloom';

/**
 * Who is live in a Syra room right now, keyed by Oxy user id.
 *
 * ONE writer — `LivePresencePoller`, mounted once at the app root — owns the
 * `['live-users']` query and pushes each result in through
 * {@link setLivePresence}. Every avatar reads its own key through
 * {@link useLiveUser}, so a post header costs a `useSyncExternalStore`
 * subscription to one key instead of a TanStack QueryObserver plus a freshly
 * built `Map` of every live user.
 *
 * Updates are diffed per key: when user A goes live, only A's subscribers are
 * notified. The snapshot a subscriber reads is the room id string (or
 * `undefined`), which is stable across unrelated updates, so React bails out
 * for everyone else too.
 *
 * Per-viewer state: `AccountSwitchReset` calls {@link resetLivePresence} on
 * every identity change, and the poller re-keys its query by viewer id.
 *
 * The state and its rules (which rows count, change-only writes, demand)
 * live in `Sources/MentionLive/LivePresenceStore.bloom`, which `.bloom`
 * readers and Android read directly. This file keeps the TS API and the
 * per-key notification React needs: the store tells its readers that `rooms`
 * changed, and this diffs it so only the users whose room changed re-render.
 */

type Listener = () => void;

const keyListeners = new Map<string, Set<Listener>>();
let lastRooms: Readonly<Record<string, string>> = store.rooms;

store.$subscribe(['rooms'], () => {
  const previous = lastRooms;
  const next = store.rooms;
  lastRooms = next;
  const changed: string[] = [];
  for (const userId of Object.keys(next)) {
    if (previous[userId] !== next[userId]) changed.push(userId);
  }
  for (const userId of Object.keys(previous)) {
    if (!Object.hasOwn(next, userId)) changed.push(userId);
  }
  for (const userId of changed) {
    const listeners = keyListeners.get(userId);
    if (!listeners) continue;
    for (const listener of Array.from(listeners)) listener();
  }
});

export interface LiveUserEntryLike {
  userId?: string | null;
  roomId?: string | null;
}

/**
 * Replace the live set with `entries`, notifying only the users whose room
 * changed (went live, went offline, or moved rooms).
 */
export function setLivePresence(entries: readonly LiveUserEntryLike[] | undefined): void {
  LivePresenceStore$setRooms(
    store,
    (entries ?? []).map((entry) => ({
      userId: entry.userId ?? undefined,
      roomId: entry.roomId ?? undefined,
    })),
  );
}

/** Drop every live entry (account switch / sign-out). */
export function resetLivePresence(): void {
  LivePresenceStore$reset(store);
}

/** Non-reactive read, for callers outside React. */
export function getLiveRoomId(userId: string | undefined): string | undefined {
  return userId ? LivePresenceStore$roomId(store, userId) : undefined;
}

function subscribeToUser(userId: string, listener: Listener): () => void {
  let listeners = keyListeners.get(userId);
  if (!listeners) {
    listeners = new Set();
    keyListeners.set(userId, listeners);
  }
  listeners.add(listener);
  LivePresenceStore$addReader(store);

  return () => {
    const current = keyListeners.get(userId);
    if (current?.delete(listener)) {
      if (current.size === 0) keyListeners.delete(userId);
      LivePresenceStore$removeReader(store);
    }
  };
}

const noopUnsubscribe = () => undefined;

export interface LiveUserState {
  /** Whether the user is currently live in a Syra room. */
  isLive: boolean;
  /** The live room to join, or `undefined` when the user is not live. */
  roomId: string | undefined;
}

/**
 * Keyed, reactive read of one user's live state. Re-renders only when THIS
 * user's room changes. `userId` undefined reads as not live and subscribes to
 * nothing (it also does not count as demand for the poll).
 */
export function useLiveUser(userId: string | undefined): LiveUserState {
  const subscribe = useCallback(
    (listener: Listener) => (userId ? subscribeToUser(userId, listener) : noopUnsubscribe),
    [userId],
  );
  const getSnapshot = useCallback(() => getLiveRoomId(userId), [userId]);
  const roomId = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
  return { isLive: roomId !== undefined, roomId };
}

const subscribeToDemand = (listener: Listener) => store.$subscribe(['hasDemand'], listener);

const getHasDemand = () => store.hasDemand;

/**
 * Whether any mounted component is reading live presence. The poller only runs
 * its query while this is true, which keeps the old behaviour: the app polls
 * while an avatar (or profile header) is on screen and not otherwise. Flips
 * only on the 0 <-> 1 transitions, so it re-renders the poller alone and rarely.
 */
export function useHasLivePresenceDemand(): boolean {
  return useSyncExternalStore(subscribeToDemand, getHasDemand, getHasDemand);
}
