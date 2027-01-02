import { signInAs, signOutForTests } from '@/test-support/accountScope';
import { followingRooms, readFollowingRooms, withRoomPeople } from '../followingRooms';

const mockGet = jest.fn();
jest.mock('@/lib/syraApi', () => ({
  syraLinkedClient: { get: (...args: unknown[]) => mockGet(...args) },
}));
const live = {
  _id: 'room',
  title: '  Reading  ',
  status: 'live',
  host: 'host',
  speakers: ['co-host', 'host', null, 'co-host', ' '],
  participants: ['host', 9],
};
beforeEach(() => {
  signInAs('viewer');
  mockGet.mockReset();
});
afterEach(signOutForTests);

it.each(['rooms', 'data', 'array'])(
  'uses the private following listing, preserving its order and distinct live rooms in %s',
  async (shape) => {
    const controller = new AbortController();
    const rows = [
      null,
      23,
      { ...live, title: null },
      { ...live, _id: '' },
      { ...live, host: false },
      { ...live, status: 'ended' },
      { ...live, status: 'scheduled' },
      live,
      { ...live, title: 'Duplicate' },
      {
        ...live,
        _id: undefined,
        id: 'second',
        speakers: undefined,
        participants: ['host', 'listener'],
      },
    ];
    mockGet.mockResolvedValueOnce(shape === 'array' ? rows : { [shape]: rows });
    const result = await readFollowingRooms('viewer', controller.signal);
    expect(mockGet).toHaveBeenCalledWith('/rooms', {
      params: { status: 'live', following: 'true' },
      signal: controller.signal,
    });
    expect(result).toEqual([
      { id: 'room', title: 'Reading', people: ['host', 'co-host'], count: 2 },
      { id: 'second', title: 'Reading', people: ['host'], count: 2 },
    ]);
  },
);

it('leaves missing people anonymous until the account cache supplies names', () => {
  const listing = followingRooms([{ ...live, speakers: null, title: '', participants: null }]);
  expect(withRoomPeople(listing, new Map())).toEqual([
    { id: 'room', title: '', people: [{ id: 'host', name: '' }], count: 1 },
  ]);
  expect(() => followingRooms({ error: 'unavailable' })).toThrow();
});

it.each(['aborted', 'signed out'])(
  'does not start or deliver a private request when %s',
  async (condition) => {
    const controller = new AbortController();
    mockGet.mockResolvedValueOnce({ rooms: [live] });
    const stale = readFollowingRooms('viewer', controller.signal);
    if (condition === 'aborted') controller.abort();
    else signInAs(null);
    expect(await stale).toEqual([]);
    expect(await readFollowingRooms('viewer', controller.signal)).toEqual([]);
    expect(mockGet).toHaveBeenCalledTimes(1);
  },
);
