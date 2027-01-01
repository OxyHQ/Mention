import type { HomiioClient, PublicCase } from '@oxy.so/homiio-sdk/client';
import { VisibleReferenceStore } from './VisibleReferenceStore';

// Reuse the stateless public client. Each visible batch still owns its signal
// and response, and a failed import leaves the next request free to retry.
let client: HomiioClient | undefined;

/**
 * No provider fetch or SDK initialization runs during feed hydration or import.
 * The `client` entry checks responses without Zod, so cards add no second way
 * for zod into the app (see `lib/notificationValidation`).
 */
export const homiioCases = new VisibleReferenceStore<PublicCase>(async (ids, options) => {
  if (!client) {
    const sdk = await import('@oxy.so/homiio-sdk/client');
    client ??= new sdk.HomiioClient();
  }
  return client.getPublicCases(ids, options);
});
