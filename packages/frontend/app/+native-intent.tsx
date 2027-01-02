import { legacyFeedLocation } from '@/lib/legacyFeedLocation';
import { handleSettingsLink } from '@/components/settings/settingsRoutes';

/**
 * The path an incoming URL addresses: `https://mention.earth/settings` and
 * `mention://settings` both mean `/settings` (a custom scheme's "host" is the
 * first path segment, which is how Expo Router reads it too).
 */
export function linkPath(url: string): string {
  const match = /^[a-z][a-z0-9+.-]*:\/\/([^/?#]*)(.*)$/i.exec(url);
  if (!match) return url;
  const [, authority, rest] = match;
  if (/^https?:/i.test(url) || !authority) return rest || '/';
  return `/${authority}${rest}`;
}

/**
 * Every native link passes through here before Expo Router navigates.
 *
 * Settings is a modal, so its links open the modal and never navigate: a warm
 * link returns null (stay where the reader is), a cold one lands on Home with
 * the modal over it. See `components/settings/settingsRoutes.ts` for why a
 * settings screen in the native stack is not an option.
 */
export function redirectSystemPath({
  path,
  initial,
}: {
  path: string;
  initial: boolean;
}): string | null {
  try {
    const target = linkPath(path);
    if (handleSettingsLink(target)) return initial ? '/' : null;
    // The installation QR opens Home when the app already handles the link.
    if (/^\/app\/?(?:[?#].*)?$/.test(target)) return '/';
    const feed = legacyFeedLocation(target);
    if (feed) return feed;
    // The web Worker handles these same legacy links. Never pass arbitrary
    // incoming URL parameters to the external messaging app.
    const chat = /^\/messages(?:\/([A-Za-z0-9_-]+))?\/?(?:[?#].*)?$/.exec(target);
    if (chat) return chat[1] ? `/chat/${chat[1]}` : '/chat';
  } catch {
    // A throw here crashes the app; an unhandled link must still open normally.
  }
  return path;
}
