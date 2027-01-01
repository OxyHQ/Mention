import { coverImages, publicImages } from '../coverLibrary';

const library = { list: jest.fn(), access: jest.fn() };
const mine = {
  id: 'image',
  ownerUserId: 'reader',
  status: 'active',
  mime: 'image/png',
  originalName: 'River',
};
const thumb = {
  allowed: true,
  url: 'https://example.test/river.png',
  visibility: 'public',
  mime: 'image/png',
};

beforeEach(() => jest.resetAllMocks());

it('lists only permitted, already public, active images owned by this reader, and paginates past rejected assets', async () => {
  library.list.mockResolvedValueOnce({
    files: [
      mine,
      { ...mine, id: 'private' },
      { ...mine, id: 'unlisted' },
      { ...mine, id: 'denied' },
      { ...mine, id: 'film', mime: 'video/mp4' },
      { ...mine, id: 'remote', ownerUserId: 'someone' },
      { ...mine, id: 'unknown', ownerUserId: undefined },
      { ...mine, id: 'removed', status: 'blocked' },
      { ...mine, id: 'trash', status: 'trash' },
    ],
    hasMore: true,
  });
  library.access.mockResolvedValueOnce({
    results: {
      image: thumb,
      private: { ...thumb, visibility: 'private' },
      unlisted: { ...thumb, visibility: 'unlisted' },
      denied: { allowed: false },
    },
  });
  const result = await coverImages(library, 'reader', 40, () => true);
  expect(library.list).toHaveBeenCalledWith({ limit: 40, offset: 40 });
  expect(library.access).toHaveBeenCalledWith(
    ['image', 'private', 'unlisted', 'denied'].map((fileId) => ({ fileId, variant: 'thumb' })),
  );
  expect(result).toEqual({ images: [{ id: 'image', url: thumb.url, name: 'River' }], next: 49 });
});

it('skips a non-image page without requesting thumbnail URLs and stops on an empty response', async () => {
  library.list.mockResolvedValueOnce({ files: [{ ...mine, mime: 'audio/mp3' }], hasMore: true });
  library.list.mockResolvedValueOnce({ files: [], hasMore: true });
  expect(await coverImages(library, 'reader', 0, () => true)).toEqual({ images: [], next: 1 });
  expect(await coverImages(library, 'reader', 1, () => true)).toEqual({
    images: [],
    next: undefined,
  });
  expect(library.access).not.toHaveBeenCalled();
});

it('rechecks access before saving if a public image changed or was withdrawn', async () => {
  library.access.mockResolvedValueOnce({ results: { image: thumb } });
  library.access.mockResolvedValueOnce({ results: { image: { ...thumb, visibility: 'private' } } });
  library.access.mockResolvedValueOnce({ results: {} });
  expect((await publicImages(library, ['image'])).has('image')).toBe(true);
  expect((await publicImages(library, ['image'])).has('image')).toBe(false);
  expect((await publicImages(library, ['image'])).has('image')).toBe(false);
});

it.each([0, 1, 2])('abandons library reads when the sheet closes at step %s', async (allowed) => {
  let calls = 0;
  library.list.mockResolvedValue({ files: [mine] });
  library.access.mockResolvedValue({ results: { image: thumb } });
  await expect(coverImages(library, 'reader', 0, () => calls++ < allowed)).rejects.toThrow();
  expect(library.list).toHaveBeenCalledTimes(allowed > 0 ? 1 : 0);
  expect(library.access).toHaveBeenCalledTimes(allowed > 1 ? 1 : 0);
});
