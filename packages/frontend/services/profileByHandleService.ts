import type { User } from '@oxy.so/core';
import { authenticatedClient } from '@/utils/api';

/**
 * A profile by handle, from Mention's backend (`GET /profile/by-handle`).
 *
 * The ONLY way the app reads a federated (`user@host`) profile. It used to ask
 * Oxy straight from the browser (`oxyServices.users.resolveHandle`, i.e.
 * `GET api.oxy.so/profiles/resolve`), which runs WebFinger / ActivityPub /
 * atproto discovery: the browser was starting Oxy's internal federation work.
 * Mention's backend now does that server-to-server, under its own instance
 * policy, and caches the public profile for every reader.
 *
 * `null` is every "nothing to show" alike (unknown, refused, erased); the
 * backend never tells them apart. A rejection is a real failure (the backend
 * answers 503 when Oxy could not answer), so React Query can retry it instead of
 * showing "Profile not found" for an outage.
 *
 * Sent through the authenticated client so a signed-in reader's profile carries
 * their `relationship` (`followsYou` / `isFollowing`); an anonymous reader's
 * request goes out without credentials and gets the public profile.
 */
export async function fetchProfileByHandle(
  handle: string,
  signal?: AbortSignal,
): Promise<User | null> {
  const response = await authenticatedClient.get<{ profile?: User | null }>('/profile/by-handle', {
    params: { handle },
    signal,
  });
  return response.data?.profile ?? null;
}
