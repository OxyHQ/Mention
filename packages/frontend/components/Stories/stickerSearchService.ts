import type { Sticker, StickersClient } from '@oxy.so/stickers';
import type { StoryLocationConfig } from '@mention/shared-types/story';
import { oxyServices } from '@/lib/oxyServices';

export const STORY_GRID_SIZE = 9;
const SEARCH_SIZE = 8;

interface Place {
  id?: string;
  name?: string;
  displayName?: string;
  metadata?: { placeId?: string | number };
  coordinates?: { lat?: number; lon?: number };
}

export interface StoryPlace {
  location: StoryLocationConfig;
  detail: string;
}

export async function findPlaces(query: string, signal: AbortSignal): Promise<StoryPlace[]> {
  const { results } = await oxyServices.http.get<{ results: Place[] }>('/location-search/search', {
    params: { query, limit: SEARCH_SIZE },
    signal,
    cache: false,
    retry: false,
  });
  return (results ?? []).slice(0, SEARCH_SIZE).flatMap((entry) => {
    const full = entry.name?.trim();
    if (!full) return [];
    const display = entry.displayName ?? '';
    const detail = display.startsWith(full)
      ? display.slice(full.length).trim().replace(/^,\s*/, '')
      : display;
    const id = String(entry.metadata?.placeId ?? entry.id ?? '');
    const { lat, lon } = entry.coordinates ?? {};
    return [
      {
        detail,
        location: {
          name: full.slice(0, 80),
          ...(id && id.length <= 128 ? { placeId: id } : {}),
          ...(typeof lat === 'number' && Math.abs(lat) <= 90 ? { lat } : {}),
          ...(typeof lon === 'number' && Math.abs(lon) <= 180 ? { lon } : {}),
        },
      },
    ];
  });
}

export async function findPeople(query: string, signal: AbortSignal) {
  const { data } = await oxyServices.users.search(query, { limit: SEARCH_SIZE }, { signal });
  return data.flatMap((user) => {
    const handle = (user.username || (typeof user.handle === 'string' ? user.handle : ''))
      .trim()
      .replace(/^@/, '');
    if (!user.id || !handle || /[\s/\\?#%]/.test(handle)) return [];
    return [{ user, handle: `@${handle}` }];
  });
}

/** Only public packs, never the user's private sticker history. The SDK has
 * no per-request signal here. Check cancellation before opening each pack. */
export async function findStickers(client: StickersClient, term: string, signal: AbortSignal) {
  const found: Sticker[] = [];
  if (term) {
    found.push(...(await client.search({ q: term }, { limit: STORY_GRID_SIZE })));
  } else {
    const { items } = await client.listPacks({ limit: 3 });
    for (const pack of items.slice(0, 3)) {
      if (signal.aborted || found.length >= STORY_GRID_SIZE) break;
      const contents = await client.getPack(pack.slug);
      if (contents) found.push(...contents.stickers);
    }
  }
  return found
    .filter((entry) => entry.fallback?.url?.startsWith('https://'))
    .slice(0, STORY_GRID_SIZE);
}
