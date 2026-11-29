/**
 * How often each followed ActivityPub account's outbox is read.
 *
 * The inbox already delivers followed accounts' posts, and the outbox read is the
 * net under it. An account earns a longer wait only with evidence that the inbox
 * works for it: a post has recently arrived from anyone, from its server and from
 * itself, and its last read found nothing the inbox had missed. Each such read
 * doubles the wait, from the 15-minute tick up to 24 hours
 * (`MtnConfig.federation.followedPollBackoff.activityPub`). A read that finds a
 * missed post, any missing evidence, and an unreachable Redis all put it back on
 * every tick.
 *
 * State and evidence are Redis keys that expire by themselves; losing them only
 * means reading more often. `FEDERATION_FOLLOWED_POLL_BACKOFF` decides whether
 * a wait is honoured (`enforce`) or only counted (`shadow`).
 */

import { MtnConfig } from '@mention/shared-types';
import { config } from '../../config';
import { getRedisClient } from '../../utils/redis';
import { withRedisFallback } from '../../utils/redisHelpers';
import { logger } from '../../utils/logger';

const INBOX_KEY = 'federation:push:inbox';
const domainKey = (host: string) => `federation:push:domain:${host}`;
const actorKey = (uri: string) => `federation:push:actor:${uri}`;
const stateKey = (uri: string) => `federation:ap-poll:${uri}`;

/** The inbound activities that carry a post: what the outbox read also finds. */
const PUSHED_CONTENT_TYPES: ReadonlySet<string> = new Set(['Create', 'Announce']);

/** What the last read of an account left behind. Times are unix milliseconds. */
interface PollState {
  intervalMs: number;
  dueAt: number;
  /** The last read that completed, which the next one judges push against. */
  readAt: number;
}

export interface FollowedPollPlan {
  actorUri: string;
  /** False when the account's wait is still running. */
  due: boolean;
  /** Recent inbox deliveries from anyone, from its server and from itself. */
  pushSeen: boolean;
  state?: PollState;
}

export interface FollowedPollResult {
  /** The read did not complete, so it says nothing about push. */
  failed: boolean;
  /** When each post this read stored for the first time was published. */
  publishedAt: readonly Date[];
}

function hostOf(uri: string): string | undefined {
  try {
    return new URL(uri).hostname.toLowerCase();
  } catch {
    return undefined;
  }
}

const seconds = (ms: number) => Math.ceil(ms / 1_000);

/**
 * Note a post the inbox accepted from `actorUri`, whose signature was verified.
 * Never throws.
 */
export async function recordInboxDelivery(activityType: unknown, actorUri: string): Promise<void> {
  if (config.federation.followedPollBackoff === 'off') return;
  const type = Array.isArray(activityType) ? activityType[0] : activityType;
  const host = hostOf(actorUri);
  if (typeof type !== 'string' || !PUSHED_CONTENT_TYPES.has(type) || !host) return;
  const { inboxWindowMs, domainWindowMs, actorWindowMs } =
    MtnConfig.federation.followedPollBackoff.activityPub;
  const client = getRedisClient();
  try {
    await withRedisFallback(
      client,
      async () => {
        await Promise.all([
          client.setEx(INBOX_KEY, seconds(inboxWindowMs), '1'),
          client.setEx(domainKey(host), seconds(domainWindowMs), '1'),
          client.setEx(actorKey(actorUri), seconds(actorWindowMs), '1'),
        ]);
      },
      undefined,
      'ap-poll:delivery',
    );
  } catch (error) {
    logger.warn('[FedSync] could not record an inbox delivery', { error: String(error) });
  }
}

function parseState(raw: string | null | undefined): PollState | undefined {
  if (!raw) return undefined;
  try {
    const { intervalMs, dueAt, readAt } = JSON.parse(raw) as Partial<PollState>;
    return Number.isFinite(intervalMs) && Number.isFinite(dueAt) && Number.isFinite(readAt)
      ? ({ intervalMs, dueAt, readAt } as PollState)
      : undefined;
  } catch {
    return undefined;
  }
}

/** Which followed accounts are due at `now`. Everyone, whenever it cannot be told. */
export async function planFollowedPolls(
  actorUris: readonly string[],
  now: number,
): Promise<Map<string, FollowedPollPlan>> {
  const everyone = () =>
    new Map(
      actorUris.map((actorUri) => [actorUri, { actorUri, due: true, pushSeen: false }] as const),
    );
  if (actorUris.length === 0) return new Map();
  const { dueSlackMs } = MtnConfig.federation.followedPollBackoff.activityPub;
  const client = getRedisClient();
  try {
    return await withRedisFallback<Map<string, FollowedPollPlan>>(
      client,
      async () => {
        const hosts = [...new Set(actorUris.flatMap((uri) => hostOf(uri) ?? []))];
        const [inbox, domains, actors, states] = await Promise.all([
          client.get(INBOX_KEY),
          hosts.length > 0 ? client.mGet(hosts.map(domainKey)) : [],
          client.mGet(actorUris.map(actorKey)),
          client.mGet(actorUris.map(stateKey)),
        ]);
        const pushingHosts = new Set(hosts.filter((_, index) => Boolean(domains[index])));
        return new Map(
          actorUris.map((actorUri, index) => {
            const host = hostOf(actorUri);
            const pushSeen = Boolean(inbox && host && pushingHosts.has(host) && actors[index]);
            const state = parseState(states[index] as string | null);
            const due = !(pushSeen && state && now < state.dueAt - dueSlackMs);
            return [actorUri, { actorUri, due, pushSeen, state }] as const;
          }),
        );
      },
      everyone(),
      'ap-poll:plan',
    );
  } catch (error) {
    logger.warn('[FedSync] could not plan the followed polls', { error: String(error) });
    return everyone();
  }
}

/**
 * Whether this read found a post push should have delivered: published since the
 * last read, and long enough ago not to be merely still on its way.
 *
 * Only an enforced read comes late enough to tell. A `shadow` read comes every
 * tick, stores the young post, and no later read can find it again, so there every
 * post it got first counts: an upper bound, rather than the few old enough.
 */
export function missedByPush(
  plan: FollowedPollPlan,
  result: FollowedPollResult,
  now: number,
): boolean {
  if (!plan.state) return false;
  const { missGraceMs } = MtnConfig.federation.followedPollBackoff.activityPub;
  const from = plan.state.readAt - missGraceMs;
  const until =
    config.federation.followedPollBackoff === 'enforce'
      ? now - missGraceMs
      : Number.POSITIVE_INFINITY;
  return result.publishedAt.some((date) => date.getTime() > from && date.getTime() < until);
}

/** The wait after this read. */
export function nextPollIntervalMs(plan: FollowedPollPlan, result: FollowedPollResult): number {
  const { minPollIntervalMs, maxPollIntervalMs } =
    MtnConfig.federation.followedPollBackoff.activityPub;
  if (result.failed || !plan.pushSeen || !plan.state) return minPollIntervalMs;
  return Math.min(Math.max(plan.state.intervalMs, minPollIntervalMs) * 2, maxPollIntervalMs);
}

/**
 * Store what one read means for the next. A missed post forgets the account's
 * wait and its push evidence, so it is read every tick until the inbox delivers
 * from it again. A read that failed, even one that stored some posts, keeps the
 * last completed read as the boundary, so the next one pages back to it; after
 * twice the longest wait with nothing completing, the boundary is given up. Never
 * throws.
 */
export async function recordFollowedPoll(
  plan: FollowedPollPlan,
  result: FollowedPollResult,
  now: number,
): Promise<void> {
  const { minPollIntervalMs, maxPollIntervalMs } =
    MtnConfig.federation.followedPollBackoff.activityPub;
  const missed = missedByPush(plan, result, now);
  const intervalMs = missed ? minPollIntervalMs : nextPollIntervalMs(plan, result);
  const boundary = plan.state?.readAt;
  const keepBoundary =
    result.failed && boundary !== undefined && now - boundary <= maxPollIntervalMs * 2;
  const state: PollState = {
    intervalMs,
    dueAt: now + intervalMs,
    // A failed read judged nothing: the next one still answers for its window.
    readAt: keepBoundary ? boundary : now,
  };
  const client = getRedisClient();
  try {
    await withRedisFallback(
      client,
      async () => {
        if (missed) {
          await client.del(actorKey(plan.actorUri));
          if (!keepBoundary) {
            await client.del(stateKey(plan.actorUri));
            return;
          }
        }
        await client.setEx(
          stateKey(plan.actorUri),
          seconds(maxPollIntervalMs * 2),
          JSON.stringify(state),
        );
      },
      undefined,
      'ap-poll:record',
    );
  } catch (error) {
    logger.warn('[FedSync] could not record a followed poll', { error: String(error) });
  }
}
