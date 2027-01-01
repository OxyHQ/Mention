import { WATCH_TAB_SLUGS, watchTabOfSegment, type WatchTab } from '@mention/shared-types/film';

export type BrowseTab = Exclude<WatchTab, 'clips'>;

export function watchTabPath(tab: WatchTab): '/watch' | `/watch/${Exclude<WatchTab, 'all'>}` {
  return tab === 'all' ? '/watch' : `/watch/${WATCH_TAB_SLUGS[tab] as Exclude<WatchTab, 'all'>}`;
}

export function watchRoute(pathname: string) {
  const path = pathname.replace(/\/$/, '');
  if (path === '/watch') return 'catalog';
  if (!path.startsWith('/watch/')) return undefined;
  const part = path.slice('/watch/'.length);
  const tab = watchTabOfSegment(part)?.tab;
  if (tab === 'clips') return 'clips';
  return tab ? 'catalog' : 'detail';
}

export const WATCH_RAIL_FROM = 990;

const cinema = { contentMaxWidth: 'none', navigationAlign: 'edge' } as const;
const player = {
  ...cinema,
  navFrom: 'md',
  // 260 navigation + 620 reading width + 350 suggestions + 8 frame.
  navExpandedFrom: 1238,
} as const;

/** A full-width Watch page still belongs to Mention's existing sidebar.
 * Clips owns the reel layout and each Deck column keeps its own geometry. */
export function watchShell(
  route: ReturnType<typeof watchRoute>,
  hasRail: boolean,
  inDeck: boolean,
) {
  if (inDeck || !route || route === 'clips') return;
  return route === 'detail' && hasRail ? player : cinema;
}

export function watchAddress(id: string, mediaIndex?: number) {
  const path = `/watch/${encodeURIComponent(id)}`;
  return mediaIndex === undefined ? path : `${path}/${mediaIndex}`;
}

export function watchNumber(value: string | undefined) {
  if (typeof value !== 'string' || !/^\d+$/.test(value)) return;
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) ? parsed : undefined;
}

export function validPlaylistId(id?: string): id is string {
  return typeof id === 'string' && /^[a-z0-9_-]{1,128}$/i.test(id);
}

export function watchTarget(
  id: string,
  mediaIndex?: number,
  startAt?: number,
  queue?: { list: string; shuffle?: boolean },
) {
  const params = {
    id,
    ...(startAt !== undefined ? { t: String(startAt) } : {}),
    ...(queue?.list ? { list: queue.list, ...(queue.shuffle ? { shuffle: '1' } : {}) } : {}),
  };
  return mediaIndex === undefined
    ? { pathname: '/watch/[id]' as const, params }
    : {
        pathname: '/watch/[id]/[mediaIndex]' as const,
        params: { ...params, mediaIndex: String(mediaIndex) },
      };
}

export function filmTarget(id: string, startAt?: number, details = false) {
  return {
    pathname: '/watch/[id]' as const,
    params: {
      id,
      ...(startAt !== undefined ? { t: String(startAt) } : details ? { mode: 'details' } : {}),
    },
  };
}
