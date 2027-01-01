import { readCatalog, readFilm, readHistory, readWatchPosition } from '../watchData';
import { watchPlayerHasRail } from '../watchFilmIds';

const mockPublic = jest.fn();
const mockPrivate = jest.fn();
jest.mock('@/utils/api', () => ({
  authenticatedClient: { get: (...args: unknown[]) => mockPrivate(...args) },
  publicClient: { get: (...args: unknown[]) => mockPublic(...args) },
}));
jest.mock('@/stores/trendsStore', () => ({ useTrendsStore: jest.fn() }));
jest.mock('@oxy.so/services/ui/client', () => ({ useAuth: jest.fn() }));

const signal = new AbortController().signal;
beforeEach(() => jest.clearAllMocks());

it('loads the exact film position from the reader’s private history', async () => {
  mockPrivate.mockResolvedValue({ data: { positions: { film: { position: 67, mediaIndex: 0 } } } });
  await expect(readWatchPosition('film', signal)).resolves.toEqual({ position: 67, mediaIndex: 0 });
  expect(mockPrivate).toHaveBeenCalledWith('/watch/history/positions', {
    params: { postIds: 'film' },
    signal,
    retry: false,
  });
  await expect(readWatchPosition('other', signal)).resolves.toBeNull();
  expect(mockPublic).not.toHaveBeenCalled();
});

it('only registers routing hints for the active catalog, film and history reads', async () => {
  const request = new AbortController();
  const item = { id: 'fd1', video: { hlsUrl: 'https://cloud.example/stream.m3u8' } };
  const catalog = {
    featured: { id: 'aa1' },
    rows: [{ films: [{ id: 'bb2' }] }],
    sections: [{ films: [{ id: 'cc3' }] }],
  };
  const history = { items: [{ postId: 'p1', film: { id: 'ee4' } }] };
  const start = (signal: AbortSignal) => {
    mockPublic.mockResolvedValueOnce({ data: catalog }).mockResolvedValueOnce({ data: item });
    mockPrivate.mockResolvedValueOnce({ data: history });
    return Promise.all([
      readCatalog('ca', 'ca,en', undefined, signal),
      readFilm('fd1', 'ca', undefined, signal),
      readHistory(signal, 'en'),
    ]);
  };
  const ids = ['aa1', 'bb2', 'cc3', 'fd1', 'ee4'];
  const pending = start(request.signal);
  request.abort();
  await pending;
  for (const id of ids) expect(watchPlayerHasRail(`/watch/${id}`)).toBe(true);
  await start(signal);
  for (const id of ids) expect(watchPlayerHasRail(`/watch/${id}`)).toBe(false);
  expect(mockPublic).toHaveBeenCalledWith('/watch/films', {
    signal,
    params: { lang: 'ca', langs: 'ca,en' },
  });
});

it('sends one localized, abortable anonymous catalog lookup and requires a published HLS source', async () => {
  const data = { id: 'film', video: { hlsUrl: 'https://cloud.example/stream.m3u8' } };
  mockPublic
    .mockResolvedValueOnce({ data })
    .mockResolvedValueOnce({ data: { video: { url: 'raw' } } });
  expect(await readFilm('legacy/slug', 'es', undefined, signal)).toEqual({
    kind: 'film',
    film: data,
  });
  expect(mockPublic).toHaveBeenCalledWith('/watch/films/legacy%2Fslug', {
    params: { lang: 'es' },
    signal,
  });
  expect(await readFilm('not-ready', 'es', undefined, signal)).toEqual({ kind: 'missing' });
  expect(mockPrivate).not.toHaveBeenCalled();
});

it('keeps geography blocks separate from missing titles and never downgrades an expired account', async () => {
  mockPrivate
    .mockRejectedValueOnce({ status: 451 })
    .mockRejectedValueOnce({ status: 404 })
    .mockRejectedValueOnce({ status: 401 });
  expect(await readFilm('one', 'ca', 'viewer', signal)).toEqual({ kind: 'blocked' });
  expect(await readFilm('two', 'ca', 'viewer', signal)).toEqual({ kind: 'missing' });
  await expect(readFilm('three', 'ca', 'viewer', signal)).rejects.toMatchObject({ status: 401 });
  expect(mockPublic).not.toHaveBeenCalled();
  expect(mockPrivate).toHaveBeenCalledWith('/watch/films/one', {
    params: { lang: 'ca' },
    signal,
    retry: false,
  });
});

it('uses only the signed-in client for history and preserves the order returned by the server', async () => {
  const items = [
    { postId: 'one', mediaIndex: 2 },
    { postId: 'film', film: { id: 'film' } },
  ];
  const page = { items, hasMore: true, nextCursor: 'next' };
  mockPrivate.mockResolvedValueOnce({ data: page });
  expect(await readHistory(signal, 'es', 'first')).toBe(page);
  expect(mockPrivate).toHaveBeenCalledWith('/watch/history', {
    signal,
    retry: false,
    params: { lang: 'es', cursor: 'first' },
  });
  expect(mockPublic).not.toHaveBeenCalled();
});
