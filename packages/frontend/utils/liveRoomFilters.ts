import { ROOM_CATEGORIES, type RoomCategory, type RoomListFilters } from '@/lib/syraApi';

/**
 * The Live Rooms list's filters and ranking hint.
 *
 * The categories are Syra's own set; the languages are the ones this app is
 * translated into, each named in its own words (a language is recognised in its
 * own script, whatever the app is shown in). Both filters run on Syra, so a page of
 * rooms is never thinned out on the device.
 */

export const LIVE_ROOM_CATEGORIES: readonly RoomCategory[] = ROOM_CATEGORIES;

export const LIVE_ROOM_LANGUAGES = [
  { code: 'en', name: 'English' },
  { code: 'es', name: 'Español' },
  { code: 'fr', name: 'Français' },
  { code: 'de', name: 'Deutsch' },
  { code: 'it', name: 'Italiano' },
  { code: 'pt', name: 'Português' },
  { code: 'ca', name: 'Català' },
  { code: 'ar', name: 'العربية' },
  { code: 'hi', name: 'हिन्दी' },
  { code: 'bn', name: 'বাংলা' },
  { code: 'id', name: 'Bahasa Indonesia' },
  { code: 'ja', name: '日本語' },
  { code: 'zh', name: '中文' },
  { code: 'ru', name: 'Русский' },
  { code: 'tr', name: 'Türkçe' },
] as const;

/**
 * The viewer's language as a room language: the primary subtag of the app's
 * language (`es-MX` → `es`), or `undefined` when it is not one Syra can match.
 */
export function viewerRoomLanguage(appLanguage: string | null | undefined): string | undefined {
  const primary = (appLanguage ?? '').trim().toLowerCase().split(/[-_]/)[0] ?? '';
  return /^[a-z]{2,3}$/.test(primary) ? primary : undefined;
}

export interface RoomListSelection {
  category: RoomCategory | null;
  language: string | null;
}

/**
 * What the LIVE list asks Syra for: the picked filters, and — always — the
 * viewer's language as a ranking hint, so the rooms they can follow come first
 * without the others disappearing.
 */
export function liveRoomListFilters(
  selection: RoomListSelection,
  appLanguage: string | null | undefined,
): RoomListFilters {
  const preferLanguage = viewerRoomLanguage(appLanguage);
  return {
    sort: 'trending',
    ...(selection.category ? { category: selection.category } : {}),
    ...(selection.language ? { language: selection.language } : {}),
    ...(preferLanguage ? { preferLanguage } : {}),
  };
}
