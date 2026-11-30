/**
 * Notifications' island, got ready from the tab bar (P3): on a press-in on its tab, before the press
 * lands, the island is handed the props it drew last and composed ahead (`BloomIslands.prepare`),
 * so the page draws its rows the moment it is in front. Bloom calls it through the destination's
 * `prepare`, never for the page already in front.
 *
 * Until the screen has drawn the island once there is nothing to hand it, and this does nothing;
 * nor on web or with the island off, where nothing is ever remembered. Native `prepare` is a no-op
 * for a key whose host is already shown.
 */
import { islands } from '@/components/Feed/island/islandChannel';

/** The Notifications island's one key: the tab keeps one composition. */
export const NOTIFICATIONS_ISLAND_KEY = 'notifications';

let lastProps: string | null = null;

/** What the screen last sent the island (`NotificationsIslandList`). */
export function rememberNotificationsIslandProps(json: string): void {
  lastProps = json;
}

export function prepareNotificationsIsland(): void {
  if (!islands || lastProps === null) return;
  islands.setProps(NOTIFICATIONS_ISLAND_KEY, lastProps);
  islands.prepare?.(NOTIFICATIONS_ISLAND_KEY, 'NotificationsIsland');
}

/** Tests only: forget the props, as a fresh launch has none. */
export function resetNotificationsIslandPrepare(): void {
  lastProps = null;
}
