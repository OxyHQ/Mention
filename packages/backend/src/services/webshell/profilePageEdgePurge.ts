/**
 * Take a profile's public page off the edge when it stops being what the page says: the account was erased, or its profile changed
 * (a rename leaves the old handle's page saying whose it was).
 *
 * WHY — `/@<handle>` is kept by Bloom's edge Worker for the origin's `s-maxage=300` with `stale-while-revalidate=3600`
 * (`ENTITY_PREVIEW_CACHE`), and the origin keeps the page's card for an hour (`webShellOgCache`). Post pages were purged
 * when they changed (`postPageEdgePurge.ts`); profile pages were not, so an erased account's profile was still served as a 200, with
 * its name and bio, for over an hour after Oxy deleted it, while the origin itself answered 404 (2026-12-31).
 *
 * HOW — the same as the post pages, on the same queue: {@link purgeProfilePages} evicts the origin's cards of these handles, queues
 * one job per 30 handles (Cloudflare's limit of a call), and the worker evicts again and purges the prefix `host/@handle` of every
 * web host's zone (the prefix covers the trailing slash, a sub-tab and any query). Never rejects; a purge that cannot happen is logged
 * as a post page's is, and the page then leaves the edge when its lifetime runs out, as it did before.
 */
import { config, getCloudflarePurgeToken } from '../../config';
import { enqueuePostPageEdgePurge } from '../../queue/producers';
import {
  POST_PAGE_EDGE_PURGE_DELAY_MS,
  POST_PAGE_EDGE_PURGE_PRIORITY_ACTION,
} from '../../queue/constants';
import type { ProfilePagePurgeReason } from '../../queue/types';
import { knownHandlesOf } from '../accounts/profileByHandle';
import { purgeCloudflarePrefixes, CLOUDFLARE_PURGE_MAX_URLS } from './cloudflarePurgeClient';
import {
  POST_PAGE_PURGED_METRIC,
  isPostPageEdgePurgeEnabled,
  postPagePurgeTargets,
  recordPostPagePurgeFailure,
  withinQueueDeadline,
} from './postPageEdgePurge';
import { invalidateProfileOgCards } from './webShellOgCache';
import { invalidateProfilesByHandle } from '../accounts/profileByHandle';
import { logger } from '../../utils/logger';
import { metrics } from '../../utils/metrics';

/** A handle as a path segment names it: no `@` in front, no space or slash, never empty. */
function pathHandle(raw: string): string | undefined {
  const handle = raw.trim().replace(/^@/, '');
  return handle.length > 0 && handle.length <= 320 && !/[\s/?#]/.test(handle) ? handle : undefined;
}

/**
 * The addresses to purge for these handles: each as given and in lower case (the edge keeps a page under the address it was asked at,
 * and a purge by prefix is case-sensitive), once each.
 */
export function profilePageHandles(handles: readonly string[]): string[] {
  const out = new Set<string>();
  for (const raw of handles) {
    const handle = pathHandle(raw);
    if (!handle) continue;
    out.add(handle);
    out.add(handle.toLowerCase());
  }
  return [...out];
}

/** The purge prefix of one profile's page on one web origin: `host/@handle`. */
export function profilePagePrefix(handle: string, origin: string = config.web.origin): string {
  return `${new URL(origin).host}/@${handle}`;
}

/**
 * Evict the origin's cards of a profile and queue the purge of its pages, after the change has COMMITTED. `oxyUserId` finds the
 * handles the person was looked up by; `usernames` names the ones the caller knows (an erased account's own). Resolves whatever happens,
 * within the queue deadline.
 */
export async function purgeProfilePages(
  who: { oxyUserId?: string; usernames?: readonly (string | null | undefined)[] },
  reason: ProfilePagePurgeReason,
  options: { dedupeKey?: string } = {},
): Promise<void> {
  try {
    const known = who.oxyUserId ? await knownHandlesOf([who.oxyUserId]) : [];
    const handles = profilePageHandles([
      ...known,
      ...(who.usernames ?? []).filter((name): name is string => typeof name === 'string'),
    ]);
    if (handles.length === 0 && !who.oxyUserId) return;
    // The origin's own copies first: the edge refills from the origin, and a purge answered by a stale card would cache the very page it
    // removed. The by-handle profile goes with them (it holds the old name for five minutes).
    await Promise.all([
      invalidateProfileOgCards(handles, who.oxyUserId ? [who.oxyUserId] : []),
      who.oxyUserId ? invalidateProfilesByHandle([who.oxyUserId]) : Promise.resolve(),
    ]);
    if (!isPostPageEdgePurgeEnabled() || handles.length === 0) return;
    const queued: Promise<void>[] = [];
    for (let start = 0; start < handles.length; start += CLOUDFLARE_PURGE_MAX_URLS) {
      const group = handles.slice(start, start + CLOUDFLARE_PURGE_MAX_URLS);
      queued.push(
        enqueuePostPageEdgePurge(
          { kind: 'profiles', handles: group, reason },
          {
            priority: POST_PAGE_EDGE_PURGE_PRIORITY_ACTION,
            delayMs: POST_PAGE_EDGE_PURGE_DELAY_MS,
            ...(options.dedupeKey ? { dedupeKey: `profiles|${options.dedupeKey}|${start}` } : {}),
          },
        ).then(
          (accepted) => {
            // No queue (no Redis: a local run): one detached attempt, so the caller never waits on Cloudflare.
            if (!accepted) {
              runProfilePagePurge(group, reason).catch((error: unknown) =>
                recordPostPagePurgeFailure(reason, 'inline', group.length, error),
              );
            }
          },
          (error: unknown) => recordPostPagePurgeFailure(reason, 'enqueue', group.length, error),
        ),
      );
    }
    await withinQueueDeadline(
      Promise.all(queued).then(() => undefined),
      () =>
        recordPostPagePurgeFailure(
          reason,
          'enqueue',
          handles.length,
          new Error('queue deadline passed'),
        ),
    );
  } catch (error) {
    // A purge that cannot be queued costs the page its lifetime, never the action that asked.
    logger.warn('[EdgePurge] profile page purge not queued', {
      reason,
      error: error instanceof Error ? error.message : String(error),
    });
  }
}

/**
 * The worker half: evict the origin's cards once more, then ask Cloudflare to drop the pages of every web host. Throws, so BullMQ
 * retries (`postPageEdgePurgeJob.ts` decides when to give up).
 */
export async function runProfilePagePurge(
  handles: readonly string[],
  reason: ProfilePagePurgeReason,
): Promise<void> {
  const token = getCloudflarePurgeToken();
  if (!isPostPageEdgePurgeEnabled() || !token) return;
  const wanted = profilePageHandles(handles);
  if (wanted.length === 0) return;
  await invalidateProfileOgCards(wanted);
  let failure: unknown;
  for (const target of postPagePurgeTargets()) {
    try {
      await purgeCloudflarePrefixes(
        wanted.map((handle) => profilePagePrefix(handle, target.origin)),
        { zoneId: target.zoneId, token },
      );
    } catch (error) {
      failure ??= error;
    }
  }
  if (failure !== undefined) throw failure;
  metrics.incrementCounter(POST_PAGE_PURGED_METRIC, wanted.length, { reason });
}
