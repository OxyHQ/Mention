import type { OxyServices } from '@oxy.so/core';

type Library = Pick<OxyServices['assets'], 'list' | 'access'>;

// The general file manager applies its default visibility on selection. A
// highlight must be cancellable without changing any of the reader's files.
// Its save endpoint can make a cover public, so offer only already-public
// images, and verify access again on Done.
export async function publicImages(library: Library, ids: string[]) {
  const images = new Map<string, string>();
  if (!ids.length) return images;
  const { results } = await library.access(ids.map((fileId) => ({ fileId, variant: 'thumb' })));
  for (const id of ids) {
    const image = results[id];
    if (
      image?.allowed &&
      image.visibility === 'public' &&
      image.mime?.startsWith('image/') &&
      image.url
    ) {
      images.set(id, image.url);
    }
  }
  return images;
}

export async function coverImages(
  library: Library,
  viewer: string,
  offset: number,
  current: () => boolean,
) {
  if (!current()) throw new Error('Image picker closed');
  const { files, hasMore } = await library.list({ offset, limit: 40 });
  if (!current()) throw new Error('Image picker closed');
  const mine = files.filter(
    (file) =>
      file.ownerUserId === viewer && file.status === 'active' && file.mime.startsWith('image/'),
  );
  const urls = await publicImages(
    library,
    mine.map(({ id }) => id),
  );
  if (!current()) throw new Error('Image picker closed');
  return {
    images: mine.flatMap(({ id, originalName }) => {
      const url = urls.get(id);
      return url ? [{ id, url, name: originalName }] : [];
    }),
    next: hasMore && files.length ? offset + files.length : undefined,
  };
}
