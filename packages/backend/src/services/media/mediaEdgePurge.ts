/**
 * Take federated media off Cloudflare's edge the moment Mention stops serving
 * it for a policy reason.
 *
 * WHY — a Cloudflare Cache Rule may cache `/media/proxy` and `/media/poster` on
 * the API hosts for the origin's `max-age` (a day; a week for a poster). The
 * origin answers a 302 to the Oxy copy, or the remote bytes themselves, and both
 * stay at the edge after moderation removes the post, a domain is blocked or an
 * account is erased. The rule was approved on the condition that those removals
 * reach the edge at once, on both hosts.
 *
 * HOW — by cache tag (`mediaEdgeTags.ts` says why not by URL). After the write
 * has committed, {@link purgeMediaEdge} turns the removed remote URLs and
 * blocked domains into tags and queues them on the post-page purge queue
 * (`post-page-edge-purge`): one job per zone and per 100 tags, so that a job is
 * one Cloudflare call and the queue's limiter (2 a second across the fleet)
 * still bounds the calls. Its retries, its metrics and its alarm apply as they
 * do to post pages (`postPageEdgePurge.ts`, oxy-infra runbook 73).
 *
 * NEVER HOLDS OR FAILS THE ACTION — like the post-page purge: a caller waits at
 * most the queue deadline, and a purge that cannot be queued, or that Cloudflare
 * refuses until the retries run out, is logged as the gave-up line the alarm
 * watches. The entry then leaves the edge when its `max-age` runs out.
 *
 * WHAT DOES NOT PURGE — the media cache's own idle eviction (`evictionJob.ts`).
 * It deletes the Oxy copy a cached 302 points at, but only after 30 days without
 * an access, and the edge keeps a response at most a week: every 302 the edge
 * still holds was answered by the origin within the week, and that answer bumped
 * the row's `lastAccessedAt`. `mediaEdgePurge.test.ts` pins the inequality.
 *
 * OFF unless the post-page purge is on (`EDGE_CACHE_PURGE_ENABLED` and the
 * token) and a zone is configured (`CLOUDFLARE_MEDIA_PURGE_ZONES`).
 */
import { config, getCloudflarePurgeToken } from '../../config';
import { enqueuePostPageEdgePurge } from '../../queue/producers';
import { QueueFullError } from '../../queue/queueFullError';
import {
  MEDIA_EDGE_PURGE_BURST,
  MEDIA_EDGE_PURGE_SPACING_MS,
  POST_PAGE_EDGE_PURGE_DELAY_MS,
  POST_PAGE_EDGE_PURGE_PRIORITY_ACTION,
  POST_PAGE_EDGE_PURGE_PRIORITY_SWEEP,
} from '../../queue/constants';
import type { MediaEdgePurgeReason } from '../../queue/types';
import { CLOUDFLARE_PURGE_MAX_TAGS, purgeCloudflareTags } from '../webshell/cloudflarePurgeClient';
import {
  POST_PAGE_PURGE_QUEUE_DEADLINE_MS,
  POST_PAGE_PURGE_SWEEP_DEADLINE_MS,
  recordPostPagePurgeFailure,
  withinQueueDeadline,
} from '../webshell/postPageEdgePurge';
import { mediaHostOf, mediaPurgeTags } from './mediaEdgeTags';
import { logger } from '../../utils/logger';
import { metrics } from '../../utils/metrics';

export type { MediaEdgePurgeReason };

/** Cache tags Cloudflare confirmed purged. Labelled by `reason`. */
export const MEDIA_EDGE_PURGED_METRIC = 'media_edge_purged_total';

/**
 * What a purge removes: remote media URLs, and whole blocked domains (each with
 * its subdomains). `coveredDomains` are purged by another call, so their URLs
 * are not named here.
 */
export interface MediaEdgePurgeInput {
  urls?: readonly string[];
  domains?: readonly string[];
  coveredDomains?: readonly string[];
  /** Tags already worked out (`mediaPurgeTags`), as a run that gathers them across batches sends them. */
  tags?: readonly string[];
}

/** One queued call: a zone and its tags, sent after `delayMs`. */
export interface MediaEdgePurgeCall {
  zoneId: string;
  tags: string[];
  delayMs: number;
}

/** What a purge sends Cloudflare. Pure, so a dry run can report it too. */
export interface MediaEdgePurgePlan {
  tags: string[];
  calls: MediaEdgePurgeCall[];
}

/** The zones `/media/*` is cached in, once each. */
export function mediaEdgePurgeZoneIds(): string[] {
  return [...new Set(config.edgePurge.mediaZones.map((zone) => zone.zoneId))];
}

/** Whether this process purges federated media at all. */
export function isMediaEdgePurgeEnabled(): boolean {
  return config.edgePurge.enabled && mediaEdgePurgeZoneIds().length > 0;
}

function chunk<T>(items: readonly T[], size: number): T[][] {
  const chunks: T[][] = [];
  for (let start = 0; start < items.length; start += size) {
    chunks.push(items.slice(start, start + size));
  }
  return chunks;
}

/**
 * The tags and the calls for one purge: every zone gets every tag, 100 to a
 * call, the first {@link MEDIA_EDGE_PURGE_BURST} calls per zone at once and the
 * rest paced (`queue/constants.ts`). `pacedFrom` is how many calls per zone the
 * same run already queued, so a run that sends its tags in several purges is
 * paced as one.
 */
export function planMediaEdgePurge(input: MediaEdgePurgeInput, pacedFrom = 0): MediaEdgePurgePlan {
  const tags = [...new Set([...mediaPurgeTags(input), ...(input.tags ?? [])])];
  const calls: MediaEdgePurgeCall[] = [];
  if (tags.length === 0) return { tags, calls };
  const batches = chunk(tags, CLOUDFLARE_PURGE_MAX_TAGS);
  for (const zoneId of mediaEdgePurgeZoneIds()) {
    batches.forEach((batch, index) => {
      const paced = Math.max(0, pacedFrom + index - MEDIA_EDGE_PURGE_BURST + 1);
      calls.push({
        zoneId,
        tags: batch,
        delayMs: POST_PAGE_EDGE_PURGE_DELAY_MS + paced * MEDIA_EDGE_PURGE_SPACING_MS,
      });
    });
  }
  return { tags, calls };
}

/** What {@link purgeMediaEdge} did: the tags and calls it queued, and whether a full queue refused any. */
export interface MediaEdgePurgeResult {
  tags: number;
  calls: number;
  accepted: boolean;
}

const NOTHING: MediaEdgePurgeResult = { tags: 0, calls: 0, accepted: true };

/**
 * Purge these remote URLs and domains from the edge, after the write that
 * removed them has COMMITTED. Resolves whatever happens, within the queue
 * deadline (2 s for an action, 60 s for a `sweep`).
 */
export async function purgeMediaEdge(
  input: MediaEdgePurgeInput,
  reason: MediaEdgePurgeReason,
  options: { priority?: 'action' | 'sweep'; dedupeKey?: string; pacedFrom?: number } = {},
): Promise<MediaEdgePurgeResult> {
  if (!isMediaEdgePurgeEnabled()) return NOTHING;
  let plan: MediaEdgePurgePlan;
  try {
    plan = planMediaEdgePurge(input, options.pacedFrom);
  } catch (error) {
    recordPostPagePurgeFailure(reason, 'enqueue', 0, error);
    return { ...NOTHING, accepted: false };
  }
  if (plan.calls.length === 0) return NOTHING;

  const sweep = options.priority === 'sweep';
  const priority = sweep
    ? POST_PAGE_EDGE_PURGE_PRIORITY_SWEEP
    : POST_PAGE_EDGE_PURGE_PRIORITY_ACTION;
  let accepted = true;
  await withinQueueDeadline(
    queueCalls(plan.calls, reason, priority, options.dedupeKey).then((all) => {
      accepted = all;
    }),
    () =>
      recordPostPagePurgeFailure(reason, 'enqueue', 0, new Error('queue deadline passed'), {
        tags: plan.tags.length,
      }),
    sweep ? POST_PAGE_PURGE_SWEEP_DEADLINE_MS : POST_PAGE_PURGE_QUEUE_DEADLINE_MS,
  );
  return { tags: plan.tags.length, calls: plan.calls.length, accepted };
}

/** Queue every call. Never rejects; false when a full queue refused any of it. */
async function queueCalls(
  calls: readonly MediaEdgePurgeCall[],
  reason: MediaEdgePurgeReason,
  priority: number,
  dedupeKey: string | undefined,
): Promise<boolean> {
  let accepted = true;
  for (const [index, call] of calls.entries()) {
    try {
      const queued = await enqueuePostPageEdgePurge(
        { kind: 'media', zoneId: call.zoneId, tags: call.tags, reason },
        {
          priority,
          delayMs: call.delayMs,
          ...(dedupeKey ? { dedupeKey: `media|${call.zoneId}|${index}|${dedupeKey}` } : {}),
        },
      );
      if (!queued) purgeInline(call, reason);
    } catch (error) {
      if (error instanceof QueueFullError) accepted = false;
      recordPostPagePurgeFailure(reason, 'enqueue', 0, error, { tags: call.tags.length });
    }
  }
  return accepted;
}

/** No queue (no Redis: a local run). One detached attempt, so the caller never waits on Cloudflare. */
function purgeInline(call: MediaEdgePurgeCall, reason: MediaEdgePurgeReason): void {
  runMediaEdgePurge(call.zoneId, call.tags, reason).catch((error: unknown) =>
    recordPostPagePurgeFailure(reason, 'inline', 0, error, { tags: call.tags.length }),
  );
}

/**
 * The worker half: ask Cloudflare to drop every response carrying these tags in
 * this zone. Throws, so BullMQ retries; `postPageEdgePurgeJob.ts` decides when
 * to give up. A flag switched off since the job was queued drops it.
 */
export async function runMediaEdgePurge(
  zoneId: string,
  tags: readonly string[],
  reason: MediaEdgePurgeReason,
): Promise<void> {
  const token = getCloudflarePurgeToken();
  if (!config.edgePurge.enabled || !token || tags.length === 0) return;
  await purgeCloudflareTags(tags, { zoneId, token });
  metrics.incrementCounter(MEDIA_EDGE_PURGED_METRIC, tags.length, { reason });
}

// --- the proxy's blocked-host refusal ----------------------------------------

/** How long one process remembers a refused host it already queued a purge for. */
const REFUSED_HOST_MEMORY_MS = 24 * 60 * 60 * 1000;

/** Bound on that memory; past it, it starts again (one more enqueue per host, deduplicated by the queue). */
const REFUSED_HOST_MEMORY_MAX = 10_000;

/** Purge keys this process queued, with when it may queue them again. */
const refusedRecently = new Map<string, number>();

/** For tests. */
export function resetRefusedMediaEdgePurgeMemory(): void {
  refusedRecently.clear();
}

/**
 * The proxy refused media on a blocked host (`media_proxy_blocked_host_total`).
 * The origin answers it `no-store` now, but the edge may hold an answer from
 * before the block, under any of its URLs. Purge the refused host (and the
 * URL that was asked for, when a redirect led there), once a day per host
 * across the fleet: the queue drops a job whose key it already holds.
 * Fire and forget; never throws.
 */
export function scheduleRefusedMediaEdgePurge(requestedUrl: string, refusedUrl: string): void {
  try {
    if (!isMediaEdgePurgeEnabled()) return;
    const host = mediaHostOf(refusedUrl);
    if (!host) return;
    const viaRedirect = mediaHostOf(requestedUrl) !== host;
    const key = viaRedirect ? `${host}|${requestedUrl}` : host;
    const now = Date.now();
    const until = refusedRecently.get(key);
    if (until !== undefined && until > now) return;
    if (refusedRecently.size >= REFUSED_HOST_MEMORY_MAX) refusedRecently.clear();
    refusedRecently.set(key, now + REFUSED_HOST_MEMORY_MS);

    const day = new Date(now).toISOString().slice(0, 10);
    void purgeMediaEdge(
      { domains: [host], urls: viaRedirect ? [requestedUrl] : [] },
      'media_domain_block',
      { dedupeKey: `refused|${key}|${day}` },
    ).catch((error: unknown) => {
      logger.warn('[EdgePurge] refused-host media purge could not be queued', {
        error: error instanceof Error ? error.message : String(error),
      });
    });
  } catch {
    // The refusal is the enforcement; its purge must never break the response.
  }
}
