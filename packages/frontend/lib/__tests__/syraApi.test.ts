/** Room UI uses the shared session client and preserves unavailable/invalid responses. */
const mockGet = jest.fn();
const mockPost = jest.fn();
const mockPut = jest.fn();
const mockLinked = jest.fn((_options: unknown) => ({
  client: { get: mockGet, post: mockPost, put: mockPut },
}));
jest.mock('@/config', () => ({ SYRA_API_URL: 'https://api.syra.fm/api' }));
jest.mock('@/lib/oxyServices', () => ({
  oxyServices: { createLinkedClient: (options: unknown) => mockLinked(options) },
}));
jest.mock('@oxy.so/core/logger', () => ({ createLogger: () => ({ warn: jest.fn() }) }));
const {
  roomsService,
  getLiveRooms,
  getLiveUsers,
  getLivePresencePreference,
  updateLivePresencePreference,
}: typeof import('../syraApi') = require('../syraApi');

const room = { _id: 'room', id: 'room', title: 'Discussion', host: 'host', status: 'live' };
beforeEach(() => {
  mockGet.mockReset();
  mockPost.mockReset();
  mockPut.mockReset();
});
it('constructs the shared client at the Syra API boundary', () => {
  expect(mockLinked).toHaveBeenCalledWith({ baseURL: 'https://api.syra.fm/api' });
});
// The real payload Syra returns for an official radio room: identified by `id` only (no `_id`).
const wnycRoom = {
  id: '01a2d5ec-5a7c-77d9-abb5-a42665128988',
  title: 'WNYC FM',
  description: null,
  ownerType: 'profile',
  host: '6a58f614272930c46a7e3617',
  houseId: null,
  type: 'broadcast',
  broadcastKind: 'user',
  status: 'live',
  scheduledStart: null,
  startedAt: null,
  speakerPermission: 'invited',
  participants: [],
  speakers: ['6a58f614272930c46a7e3617'],
  maxParticipants: 500,
  category: 'news',
  language: 'en',
  tags: [],
  streamTitle: 'WNYC FM',
  streamStartedAt: '2027-01-02T10:30:48.515Z',
  stats: { peakListeners: 0, totalJoined: 0 },
  radio: {
    id: '01a2d5ec-599a-7b61-aa4b-313e73e1d3a0',
    stationName: 'WNYC FM',
    officialSiteUrl: 'https://www.wnyc.org/',
  },
};
it('keeps a radio room that Syra identifies by `id` only', async () => {
  mockGet.mockResolvedValue({ rooms: [wnycRoom] });
  const [parsed] = await getLiveRooms();
  expect(parsed).toMatchObject({
    _id: wnycRoom.id,
    id: wnycRoom.id,
    type: 'broadcast',
    category: 'news',
    radio: wnycRoom.radio,
  });
  mockGet.mockResolvedValue(wnycRoom);
  expect(await roomsService.getRoom(wnycRoom.id)).toMatchObject({ _id: wnycRoom.id });
  mockGet.mockResolvedValue({ room: { ...wnycRoom, id: undefined, _id: 'legacy' } });
  expect(await roomsService.getRoom('legacy')).toMatchObject({ _id: 'legacy', id: 'legacy' });
});
it.each(['rooms', 'data', 'direct'])(
  'reads the %s envelope and rejects malformed rooms',
  async (shape) => {
    const rows = [room, null, { ...room, status: 'invalid' }, { ...room, host: 12 }];
    mockGet.mockResolvedValue(shape === 'direct' ? rows : { [shape]: rows });
    expect(await getLiveRooms()).toEqual([
      { ...room, type: 'talk', participants: [], speakers: [] },
    ]);
    expect(mockGet).toHaveBeenCalledWith('/rooms', { params: { status: 'live' } });
  },
);
it('preserves stage/broadcast types and filters invalid participant identifiers', async () => {
  mockGet.mockResolvedValue({
    rooms: ['stage', 'broadcast'].map((type) => ({
      ...room,
      type,
      participants: ['person', null],
      speakers: ['speaker', 42],
    })),
  });
  expect(await roomsService.getRooms()).toEqual(
    ['stage', 'broadcast'].map((type) => ({
      ...room,
      type,
      participants: ['person'],
      speakers: ['speaker'],
    })),
  );
  expect(mockGet).toHaveBeenCalledWith('/rooms', { params: undefined });
});
it.each([null, {}, { rooms: 'bad' }])('handles non-list response %j', async (value) => {
  mockGet.mockResolvedValue(value);
  expect(await getLiveRooms()).toEqual([]);
});
it('does not invent rooms when the session request fails', async () => {
  mockGet.mockRejectedValue(new Error('session changed'));
  expect(await getLiveRooms()).toEqual([]);
  expect(await roomsService.getRoom('room')).toBeNull();
});
it.each(['room', 'data', 'direct'])('reads one room from %s', async (shape) => {
  mockGet.mockResolvedValue(shape === 'direct' ? room : { [shape]: room });
  expect(await roomsService.getRoom('room')).toMatchObject(room);
  expect(mockGet).toHaveBeenCalledWith('/rooms/room');
});
it('does not issue room commands without an identifier', async () => {
  expect(await roomsService.getRoom('')).toBeNull();
  expect(await roomsService.startRoom('')).toBe(false);
  expect(mockGet).not.toHaveBeenCalled();
  expect(mockPost).not.toHaveBeenCalled();
});
it.each(['startRoom', 'endRoom', 'leaveRoom'] as const)(
  'reports actual command success/failure for %s',
  async (method) => {
    expect(await roomsService[method]('room')).toBe(true);
    expect(mockPost).toHaveBeenCalledWith(`/rooms/room/${method.replace('Room', '')}`);
    mockPost.mockRejectedValue(new Error('forbidden'));
    expect(await roomsService[method]('room')).toBe(false);
  },
);
it('uses presence responses without adding requester headers or defaults over server values', async () => {
  mockGet.mockResolvedValueOnce({ liveUsers: [{ userId: 'person', roomId: 'room' }] });
  expect(await getLiveUsers()).toEqual([{ userId: 'person', roomId: 'room' }]);
  mockGet.mockResolvedValueOnce({});
  expect(await getLiveUsers()).toEqual([]);
  mockGet.mockResolvedValueOnce({ liveVisibility: 'speaking' });
  expect(await getLivePresencePreference()).toBe('speaking');
  mockPut.mockResolvedValueOnce({ liveVisibility: 'active' });
  expect(await updateLivePresencePreference('speaking')).toBe('active');
  mockPut.mockResolvedValueOnce({});
  expect(await updateLivePresencePreference('speaking')).toBe('speaking');
  expect(mockPut).toHaveBeenCalledWith('/rooms/me/presence-preference', {
    liveVisibility: 'speaking',
  });
});

describe('category, language and radio', () => {
  const radio = {
    id: 'station-1',
    stationName: 'Radio Ejemplo',
    officialSiteUrl: 'https://r.example',
  };

  it('keeps a known category, a language and a complete radio, and nothing else', async () => {
    mockGet.mockResolvedValue({
      rooms: [
        { ...room, _id: 'a', category: 'music', language: 'es', radio },
        { ...room, _id: 'b', category: 'gossip', radio: { id: 'x', stationName: 'No site' } },
        { ...room, _id: 'c', radio: { ...radio, streamUrl: 'https://never-sent' } },
        {
          ...room,
          _id: 'd',
          radio: { ...radio, licence: { name: 'CC BY-NC-SA 4.0', url: 'https://cc.example/' } },
        },
        { ...room, _id: 'e', radio: { ...radio, licence: { name: 'no url' } } },
      ],
    });
    const [a, b, c, d, e] = await getLiveRooms();
    expect(a).toMatchObject({ category: 'music', language: 'es', radio });
    expect(b).not.toHaveProperty('category');
    expect(b).not.toHaveProperty('radio');
    // Only the three documented radio fields survive.
    expect(c?.radio).toEqual({ ...radio, playback: 'ingress' });
    // A licence travels only whole.
    expect(d?.radio?.licence).toEqual({ name: 'CC BY-NC-SA 4.0', url: 'https://cc.example/' });
    expect(e?.radio).toEqual({ ...radio, playback: 'ingress' });
  });

  it('sends the filters and the ranking hint as query params', async () => {
    mockGet.mockResolvedValue({ rooms: [] });
    await getLiveRooms('live', {
      category: 'news',
      language: 'es',
      preferLanguage: 'es',
      sort: 'trending',
    });
    expect(mockGet).toHaveBeenCalledWith('/rooms', {
      params: {
        status: 'live',
        category: 'news',
        language: 'es',
        preferLanguage: 'es',
        sort: 'trending',
      },
    });
  });
});

describe('radio playback', () => {
  const radio = { id: 's', stationName: 'Radio Ejemplo', officialSiteUrl: 'https://r.example' };
  const parsed = async (extra: Record<string, unknown>) => {
    mockGet.mockResolvedValue({ rooms: [{ ...room, radio: { ...radio, ...extra } }] });
    return (await getLiveRooms())[0]?.radio;
  };

  it('plays an https stream straight from the station', async () => {
    expect(
      await parsed({ playback: 'direct', streamUrl: 'https://s.example/live.mp3' }),
    ).toMatchObject({
      playback: 'direct',
      streamUrl: 'https://s.example/live.mp3',
    });
  });

  it('joins on LiveKit for every other case: ingress, no statement (an older Syra), or an http stream', async () => {
    expect(await parsed({ playback: 'ingress' })).toMatchObject({ playback: 'ingress' });
    expect(await parsed({})).toMatchObject({ playback: 'ingress' });
    const http = await parsed({ playback: 'direct', streamUrl: 'http://s.example/live.mp3' });
    expect(http).toMatchObject({ playback: 'ingress' });
    expect(http).not.toHaveProperty('streamUrl');
    const noUrl = await parsed({ playback: 'direct' });
    expect(noUrl).toMatchObject({ playback: 'ingress' });
  });
});

describe('the public list', () => {
  it('asks for broadcasts only when the reader is signed out', async () => {
    mockGet.mockResolvedValue({ rooms: [] });
    await getLiveRooms('live', { type: 'broadcast', sort: 'trending' });
    expect(mockGet).toHaveBeenCalledWith('/rooms', {
      params: { status: 'live', sort: 'trending', type: 'broadcast' },
    });
  });
});
