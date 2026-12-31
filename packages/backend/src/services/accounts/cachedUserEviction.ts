/**
 * Drops every cached copy of one Oxy user this task holds. The ONE definition,
 * shared by the two signals that say a person's profile changed:
 *
 *  - Oxy's user-invalidation broadcast (`userInvalidationSubscriber`): every write
 *    to a profile publishes `{ userId, reason: 'profile', fields?, at }`, with no
 *    application id on purpose (every backend reads the channel);
 *  - Oxy's signed `profile.updated` account event
 *    (`routes/oxyAccountEvents.routes.ts`): addressed to Mention alone, sent only
 *    once Mention holds the `profile:events` capability.
 *
 * Either may arrive first, or alone (the event is at-least-once and the
 * broadcast is best-effort), so each runs the whole sweep.
 */

import type { OxyIdentityCacheEvictor } from '@oxy.so/core/server';

import { getRuntimeOxyClient } from '../../runtime/oxyClient';
import { getServiceOxyClient } from '../../utils/oxyHelpers';
import { invalidateViewerLanguages } from '../../utils/viewerLanguage';
import { queueProfileForIndexNow } from '../webshell/indexNow';
import { scheduleAuthorPostPagePurge } from '../webshell/postPageEdgePurge';
import { purgeProfilePages } from '../webshell/profilePageEdgePurge';
import { invalidateOxyAuthorVisibility } from './oxyAuthorVisibilityCache';
import { invalidateProfilesByHandle } from './profileByHandle';
import { invalidate as invalidateUserSummaries } from './userSummaryCache';

/**
 * Fan one SDK-cache eviction out to both process-level Oxy clients.
 *
 * They are separate `OxyServer` instances (service-token vs public runtime)
 * and therefore hold SEPARATE response caches, so an invalidation that swept
 * only one would leave the other answering from a stale entry. Resolved lazily
 * per event: `getRuntimeOxyClient` constructs on first use, and building it at
 * module load would drag the Oxy runtime into every importer.
 */
export function bothOxyClients(): { readonly http: OxyIdentityCacheEvictor } {
  return {
    http: {
      invalidateCache: (spec) =>
        getServiceOxyClient().http.invalidateCache(spec) +
        getRuntimeOxyClient().http.invalidateCache(spec),
    },
  };
}

/**
 * Drop the Redis copies of `userId` (user summary, the profile by handle with its
 * app-profile overlay, viewer languages, author visibility), then ask the edge
 * to re-ask Oxy before it sweeps the account's post pages. `purgeKey` names the
 * event, so the copy every task receives is one job. Never throws past its
 * callers' own handling: a failed eviction costs a TTL, never a response.
 */
export async function evictCachedUser(userId: string, purgeKey: string): Promise<void> {
  // The profile's page first: it reads the handles the person was looked up by, which the eviction below forgets, and a renamed
  // account's old address must stop showing the profile it showed.
  await purgeProfilePages({ oxyUserId: userId }, 'profile_changed', { dedupeKey: purgeKey });
  await Promise.all([
    invalidateUserSummaries([userId]),
    invalidateProfilesByHandle([userId]),
    invalidateViewerLanguages([userId]),
    invalidateOxyAuthorVisibility([userId]),
  ]);
  // After the visibility eviction, so the job asks Oxy afresh.
  await scheduleAuthorPostPagePurge(userId, purgeKey);
  queueProfileForIndexNow(userId);
}
