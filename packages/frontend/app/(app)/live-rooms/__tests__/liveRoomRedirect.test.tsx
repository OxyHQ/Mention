import TestRenderer, { act } from 'react-test-renderer';
import LiveRoomRedirect from '../live/[id]';

const mockReplace = jest.fn();
const mockJoin = jest.fn();
const mockGetRoom = jest.fn();
jest.mock('@/lib/navigation/router', () => ({
  useRouter: () => ({ replace: mockReplace }),
  useLocalSearchParams: () => ({ id: 'room-1' }),
}));
jest.mock('@/context/LiveRoomContext', () => ({ useLiveRoom: () => ({ joinLiveRoom: mockJoin }) }));
jest.mock('@/lib/syraApi', () => ({ roomsService: { getRoom: (id: string) => mockGetRoom(id) } }));

const render = async () => {
  await act(async () => {
    TestRenderer.create(<LiveRoomRedirect />);
  });
};

beforeEach(() => {
  mockReplace.mockReset();
  mockJoin.mockReset();
  mockGetRoom.mockReset();
});

describe('the live room deep link', () => {
  it("opens a direct radio room's own screen, where its player is, and joins nothing", async () => {
    mockGetRoom.mockResolvedValue({ _id: 'room-1', radio: { playback: 'direct' } });
    await render();
    expect(mockReplace).toHaveBeenCalledWith('/live-rooms/room-1');
    expect(mockJoin).not.toHaveBeenCalled();
  });

  it.each([
    ['an ordinary room', { _id: 'room-1' }],
    ['an ingress radio room', { _id: 'room-1', radio: { playback: 'ingress' } }],
    ['a room that cannot be read', null],
  ])('joins %s on LiveKit and returns to the list', async (_name, room) => {
    mockGetRoom.mockResolvedValue(room);
    await render();
    expect(mockJoin).toHaveBeenCalledWith('room-1');
    expect(mockReplace).toHaveBeenCalledWith('/live-rooms');
  });
});
