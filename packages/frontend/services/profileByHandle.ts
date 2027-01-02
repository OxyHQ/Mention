import type { User } from '@oxy.so/core';
import { authenticatedClient } from '@/utils/api';

/**
 * A federated profile by handle, through Mention's backend
 * (`GET /profile/by-handle`): Mention asks Oxy server-to-server, under its own
 * instance policy and a shared cache, instead of the browser starting Oxy's
 * discovery (`api.oxy.so/profiles/resolve`) for every profile page. `null` is
 * every way of having nothing to show; an Oxy outage is a thrown 503, retryable.
 */
export async function fetchProfileByHandle(
  handle: string,
  fresh = false,
  signal?: AbortSignal,
): Promise<User | null> {
  // `fresh` only on the reader's explicit refresh: the backend then asks Oxy
  // now instead of answering from its shared cache.
  const response = await authenticatedClient.get<{ profile: User | null }>('/profile/by-handle', {
    ...(signal && { signal }),
    params: fresh ? { handle, fresh: '1' } : { handle },
  });
  return response.data?.profile ?? null;
}
