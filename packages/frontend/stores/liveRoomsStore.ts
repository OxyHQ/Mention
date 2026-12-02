import AsyncStorage from '@react-native-async-storage/async-storage';
import { createLogger } from '@oxy.so/core/logger';
import {
  LiveRoomsStore$$shared as store,
  LiveRoomsStore$fetchLiveRooms,
  LiveRoomsStore$hideRoom,
  LiveRoomsStore$refreshObservedLiveRooms,
  LiveRoomsStore$resetViewerState,
  LiveRoomsStore$startPolling,
  LiveRoomsStore$stopPolling,
  type LiveRoom,
} from '@/Sources/MentionLive/LiveRoomsStore.bloom';
import { observableStore } from '@/lib/observableStore';
import { getLiveRooms, type Room } from '@/lib/syraApi';

const logger = createLogger('LiveRoomsStore');

const LIVE_ROOMS_STATUS = 'live';
const LEGACY_STORAGE_KEY = 'live-rooms-hidden';

interface LiveRoomsState {
  rooms: Room[];
  hasFetched: boolean;
  error: string | null;
  hiddenRoomIds: string[];
}

interface LiveRoomsActions {
  fetchLiveRooms: (opts?: { silent?: boolean }) => Promise<void>;
  refreshObservedLiveRooms: () => void;
  startPolling: () => number;
  stopPolling: (subscriptionId: number) => void;
  hideRoom: (id: string) => void;
  resetViewerState: () => void;
}

type LiveRoomsStore = LiveRoomsState & LiveRoomsActions;

/*
 * The live rooms, for TS: a facade over `Sources/MentionLive/LiveRoomsStore.bloom`'s
 * `LiveRoomsStore.shared`, the store the rail's `.bloom` widget and Android read directly. Its
 * epoch, poll leases and hides live there; this file gives it the app's Syra client.
 */

// The previous read and its content: an unchanged answer is handed back as the same value, so the
// store's write changes nothing and no reader draws again.
let lastRooms: Room[] | null = null;
let lastRoomsKey = '';

store.reader = async () => {
  try {
    const next = await getLiveRooms(LIVE_ROOMS_STATUS);
    const key = JSON.stringify(next);
    if (lastRooms && key === lastRoomsKey) return lastRooms as unknown as LiveRoom[];
    lastRooms = next;
    lastRoomsKey = key;
    return next as unknown as LiveRoom[];
  } catch (error: unknown) {
    logger.warn('Failed to fetch live rooms', { error });
    throw error;
  }
};
// v1 persisted hide choices without an owner. Never hydrate them into a different account; remove
// the legacy payload at the identity boundary.
store.onReset = () => {
  lastRooms = null;
  lastRoomsKey = '';
  void AsyncStorage.removeItem(LEGACY_STORAGE_KEY).catch(() => {});
};

const actions: LiveRoomsActions = {
  fetchLiveRooms: (opts) => LiveRoomsStore$fetchLiveRooms(store, !!opts?.silent),
  refreshObservedLiveRooms: () => LiveRoomsStore$refreshObservedLiveRooms(store),
  startPolling: () => LiveRoomsStore$startPolling(store),
  stopPolling: (subscriptionId) => LiveRoomsStore$stopPolling(store, subscriptionId),
  hideRoom: (id) => LiveRoomsStore$hideRoom(store, id),
  resetViewerState: () => LiveRoomsStore$resetViewerState(store),
};

export const useLiveRoomsStore = observableStore<typeof store, LiveRoomsStore>(
  store,
  ['rooms', 'hasFetched', 'error', 'hiddenRoomIds'],
  () => ({
    rooms: store.rooms as unknown as Room[],
    hasFetched: store.hasFetched,
    error: store.error ?? null,
    hiddenRoomIds: store.hiddenRoomIds as string[],
    ...actions,
  }),
);
