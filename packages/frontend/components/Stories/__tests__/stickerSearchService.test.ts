import type { StickersClient } from '@oxy.so/stickers';
import { oxyServices } from '@/lib/oxyServices';
import { findPeople, findPlaces, findStickers } from '../stickerSearchService';

jest.mock('@/lib/oxyServices', () => ({
  oxyServices: { users: { search: jest.fn() }, http: { get: jest.fn() } },
}));
const people = jest.mocked(oxyServices.users.search);
const places = jest.mocked(oxyServices.http.get);
const sticker = { id: 'asset', fallback: { url: 'https://static.example/still' } };
const local = { id: 'local', fallback: { url: 'file:///local.png' } };

it('chooses a real person id and handle and skips malformed accounts', async () => {
  const { signal } = new AbortController();
  const user = { id: 'a', username: 'sam' };
  const federated = { id: 'b', handle: '@reader@site.test' };
  people.mockResolvedValueOnce({
    data: [user, federated, { id: 'bad', username: 'bad/name' }, { id: 'c' }, { username: 'a' }],
  } as never);
  await expect(findPeople('sam', signal)).resolves.toEqual([
    { user, handle: '@sam' },
    { user: federated, handle: '@reader@site.test' },
  ]);
  expect(people).toHaveBeenCalledWith('sam', { limit: 8 }, { signal });
});

it('preserves zero coordinates, suppresses invalid ones and excludes the secondary line from the location', async () => {
  const { signal } = new AbortController();
  places.mockResolvedValueOnce({
    results: [
      {
        name: 'Park',
        displayName: 'Park, Town',
        coordinates: { lat: 0, lon: -20 },
        metadata: { placeId: 13 },
      },
      { name: 'Town', displayName: 'Country', coordinates: { lat: -91, lon: 300 } },
      { name: '   ' },
    ],
  } as never);
  await expect(findPlaces('park', signal)).resolves.toEqual([
    { location: { name: 'Park', placeId: '13', lat: 0, lon: -20 }, detail: 'Town' },
    { location: { name: 'Town' }, detail: 'Country' },
  ]);
  expect(places).toHaveBeenCalledWith('/location-search/search', {
    params: { query: 'park', limit: 8 },
    signal,
    retry: false,
    cache: false,
  });
});

it('queries public packs until the nine slots are full, and searches by keyword without consulting installed packs', async () => {
  const { signal } = new AbortController();
  const client = {
    listPacks: jest.fn(async () => ({
      items: [{ slug: 'one' }, { slug: 'two' }, { slug: 'three' }],
    })),
    getPack: jest
      .fn()
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce({ stickers: Array(10).fill(sticker) }),
    search: jest.fn(async () => [sticker, local]),
  } as unknown as StickersClient;
  await expect(findStickers(client, '', signal)).resolves.toHaveLength(9);
  expect(client.getPack).toHaveBeenCalledTimes(2);
  await expect(findStickers(client, 'waves', signal)).resolves.toEqual([sticker]);
  expect(client.search).toHaveBeenCalledWith({ q: 'waves' }, { limit: 9 });
  expect(client.listPacks).toHaveBeenCalledTimes(1);
});

it('never continues through the catalogue once the picker closes', async () => {
  const cancel = new AbortController();
  const client = {
    listPacks: async () => {
      cancel.abort();
      return { items: [{ slug: 'new' }] };
    },
    getPack: jest.fn(),
  } as unknown as StickersClient;
  await expect(findStickers(client, '', cancel.signal)).resolves.toEqual([]);
  expect(client.getPack).not.toHaveBeenCalled();
});
