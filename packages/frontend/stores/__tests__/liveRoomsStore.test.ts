/**
 * The live rooms: `Sources/MentionLive/LiveRoomsStore.bloom`, the one store, behind its TS facade,
 * which reads with the app's Syra client.
 */
import { getLiveRooms } from '@/lib/syraApi';
import { useLiveRoomsStore } from '../liveRoomsStore';

jest.mock('@react-native-async-storage/async-storage', () => ({
  __esModule: true,
  default: { removeItem: () => Promise.resolve() },
}));
jest.mock('@/lib/syraApi', () => ({ getLiveRooms: jest.fn() }));

const mockGetLiveRooms = getLiveRooms as jest.Mock;

const room = (id: string, participants: string[] = []) => ({
  _id: id,
  title: id,
  host: `${id}-host`,
  type: 'talk' as const,
  status: 'live' as const,
  participants,
  speakers: [],
});

beforeEach(() => {
  jest.clearAllMocks();
  useLiveRoomsStore.getState().resetViewerState();
});

describe('useLiveRoomsStore', () => {
  it('keeps the same list when a read answers the same rooms, and takes a changed one', async () => {
    mockGetLiveRooms.mockResolvedValueOnce([room('a')]);
    await useLiveRoomsStore.getState().fetchLiveRooms();
    const first = useLiveRoomsStore.getState().rooms;
    expect(first.map((item) => item._id)).toEqual(['a']);
    expect(mockGetLiveRooms).toHaveBeenCalledWith('live');

    const seen = jest.fn();
    const unsubscribe = useLiveRoomsStore.subscribe(seen);
    mockGetLiveRooms.mockResolvedValueOnce([room('a')]);
    await useLiveRoomsStore.getState().fetchLiveRooms({ silent: true });
    expect(useLiveRoomsStore.getState().rooms).toBe(first);
    expect(seen).not.toHaveBeenCalled();

    mockGetLiveRooms.mockResolvedValueOnce([room('a', ['listener'])]);
    await useLiveRoomsStore.getState().fetchLiveRooms({ silent: true });
    unsubscribe();
    expect(useLiveRoomsStore.getState().rooms[0]?.participants).toEqual(['listener']);
    expect(seen).toHaveBeenCalledTimes(1);
  });

  it('shows a failed read the reader waited on, but not a silent one', async () => {
    mockGetLiveRooms.mockRejectedValueOnce(new Error('offline'));
    await useLiveRoomsStore.getState().fetchLiveRooms({ silent: true });
    expect(useLiveRoomsStore.getState()).toMatchObject({ error: null, hasFetched: false });

    mockGetLiveRooms.mockRejectedValueOnce(new Error('offline'));
    await useLiveRoomsStore.getState().fetchLiveRooms();
    expect(useLiveRoomsStore.getState()).toMatchObject({ error: 'offline', hasFetched: true });

    mockGetLiveRooms.mockResolvedValueOnce([]);
    await useLiveRoomsStore.getState().fetchLiveRooms();
    expect(useLiveRoomsStore.getState()).toMatchObject({ error: null, rooms: [] });
  });

  it('hides a room once, and never an empty id', () => {
    const { hideRoom } = useLiveRoomsStore.getState();
    hideRoom('a');
    hideRoom('a');
    hideRoom('');
    expect(useLiveRoomsStore.getState().hiddenRoomIds).toEqual(['a']);
  });
});
