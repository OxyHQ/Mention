import { authenticatedClient } from '@/utils/api';

export interface GifItem {
  id: string;
  klipyId: string;
  slug: string;
  title: string;
  mp4Url: string;
  previewUrl: string;
  width: number;
  height: number;
}

/** The grid uses Klipy's small preview. Only the server can turn a result
 * into a shared Oxy file for the post or story that eventually uses it. */
export async function searchGifs(term: string, limit: number, signal: AbortSignal) {
  const response = await authenticatedClient.get<{ gifs: GifItem[] }>(
    term ? '/gifs/search' : '/gifs/trending',
    { params: { ...(term ? { q: term } : {}), page: '1', per_page: String(limit) }, signal },
  );
  return Array.isArray(response.data?.gifs) ? response.data.gifs : [];
}

export async function selectGif(gif: GifItem, signal?: AbortSignal) {
  const { klipyId, slug, title, mp4Url, previewUrl, width, height } = gif;
  const { data } = await authenticatedClient.post<{ fileId: string; mp4Url: string }>(
    '/gifs/use',
    { klipyId, slug, title, mp4Url, previewUrl, width, height },
    { signal },
  );
  if (!data?.fileId) throw new Error('GIF use failed - no file id');
  return data;
}
