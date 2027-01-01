import type { EventCard, VibbrClient } from '@vibbr.co/sdk';
import { VisibleReferenceStore } from './VisibleReferenceStore';

let client: VibbrClient | undefined;

/**
 * No provider fetch or SDK initialization runs during feed hydration or import.
 * The SDK checks its answers with a structural guard, not zod, so cards add no
 * second way for zod into the app (see `lib/notificationValidation`).
 */
export const vibbrEvents = new VisibleReferenceStore<EventCard>(async (ids, options) => {
  if (!client) {
    const sdk = await import('@vibbr.co/sdk');
    client ??= new sdk.VibbrClient();
  }
  const items = await client.getEventCards(ids, { signal: options.signal });
  const found = new Set(items.map((card) => card.id));
  return { items, unavailableIds: ids.filter((id) => !found.has(id)) };
});
