import { authenticatedClient } from '@/utils/api';
import { searchGifs, selectGif } from '../gifPicker';

jest.mock('@/utils/api', () => ({ authenticatedClient: { get: jest.fn(), post: jest.fn() } }));
const api = jest.mocked(authenticatedClient);
const gif = {
  id: 'local',
  klipyId: 'remote',
  title: 'Waving',
  slug: 'wave',
  mp4Url: 'https://gif.test/large.mp4',
  previewUrl: 'https://gif.test/small.mp4',
  width: 320,
  height: 180,
};

it('scopes a trend or a search to the caller’s signal and size', async () => {
  const { signal } = new AbortController();
  api.get
    .mockResolvedValueOnce({ data: { gifs: [gif] } } as never)
    .mockResolvedValueOnce({ data: {} } as never);
  await expect(searchGifs('', 9, signal)).resolves.toEqual([gif]);
  await expect(searchGifs('waves', 20, signal)).resolves.toEqual([]);
  expect(api.get.mock.calls).toEqual([
    ['/gifs/trending', { params: { per_page: '9', page: '1' }, signal }],
    ['/gifs/search', { params: { q: 'waves', per_page: '20', page: '1' }, signal }],
  ]);
});

it('imports the exact catalogue fields and rejects a missing shared file id', async () => {
  const { signal } = new AbortController();
  const { id, ...body } = gif;
  const data = { fileId: 'shared', mp4Url: 'https://media.test/asset.mp4' };
  api.post.mockResolvedValueOnce({ data } as never).mockResolvedValueOnce({ data: {} } as never);
  await expect(selectGif(gif, signal)).resolves.toEqual(data);
  expect(api.post).toHaveBeenCalledWith('/gifs/use', body, { signal });
  await expect(selectGif(gif)).rejects.toThrow('file id');
});
