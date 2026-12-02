/**
 * WHAT A PROFILE VIEW MAY SPEND ON A REMOTE ACCOUNT.
 *
 * Opening a profile is how Mention reads an account nobody here follows, and any
 * request can do it, signed out or not. `FEDERATION_PROFILE_VIEW_POLICY`
 * `enforce` bounds it:
 *
 *  - a signed-in view reads one page of the account's newest posts;
 *  - a signed-out view does too while a fleet-wide budget lasts, in all and per
 *    server, and otherwise serves what is stored;
 *  - the follow-graph crawl runs for a followed account, or for a signed-in view
 *    of its followers or following (an account that interacts with local content
 *    is crawled by the inbox, and followed ones by the periodic sweep);
 *  - starter packs and feeds are read for a followed account, or when a signed-in
 *    person opens it;
 *  - post history is read for a followed account only: no view reads more than
 *    that one page.
 *
 * A known crawler's view (`utils/crawlerRequest.ts`) starts none of it, in every
 * mode: it serves what is stored and is never `pending`. It is counted as
 * `viewer: crawler`, `decision: crawler`.
 *
 * `shadow` (default) changes nothing and counts in
 * `federation_profile_view_total` what `enforce` would answer.
 *
 * The fleet shares two things in Redis, both short-lived: one claim per account
 * being read (so a view does not start a second read, successful or not, inside
 * `cooldownMs`), and the signed-out counters of the current window. A refused
 * view writes nothing. Without Redis a signed-in view reads as before and a
 * signed-out one is refused: a budget that cannot be counted is spent.
 */

import { MtnConfig } from '@mention/shared-types';
import type { OxyAuthRequest as AuthRequest } from '@oxy.so/core/server';
import { config } from '../config';
import { existsFollow } from '../db/federation/followRepository';
import { isCrawlerRequest } from '../utils/crawlerRequest';
import { logger } from '../utils/logger';
import { metrics } from '../utils/metrics';
import { getRedisClient } from '../utils/redis';
import { withRedisFallback } from '../utils/redisHelpers';
import { crawlRemoteGraphInBackground } from './remoteGraphMirror';

/**
 * Who is looking: whether somebody is signed in, and whether a signed-out
 * request is a known crawler's, which starts no remote read at all.
 */
export interface ProfileViewer {
  signedIn: boolean;
  crawler: boolean;
}

/**
 * The viewer of this request. A signed-in request is a person's, whatever its
 * User-Agent says.
 */
export function profileViewerOf(req: AuthRequest): ProfileViewer {
  const signedIn = Boolean(req.user?.id);
  return {
    signedIn,
    crawler: !signedIn && isCrawlerRequest(req, config.federation.crawlerSignalHeader),
  };
}

/** The kinds of remote work a view can ask for. */
export type ProfileViewWork =
  | 'posts'
  | 'graph_profile'
  | 'graph_connections'
  | 'starter_feeds'
  | 'history';

/**
 * - `run`: do it.
 * - `running`: a read of this account is under way.
 * - `cooling`: one finished inside the cooldown.
 * - `over_global`, `over_host`: the signed-out budget of this window is spent.
 * - `unavailable`: the budget cannot be counted.
 * - `not_requested`: nobody follows the account and nobody signed in asked.
 * - `crawler`: a known crawler asked; it gets what is stored.
 */
export type ProfileViewDecision =
  | 'run'
  | 'running'
  | 'cooling'
  | 'over_global'
  | 'over_host'
  | 'unavailable'
  | 'not_requested'
  | 'crawler';

const claimKey = (subject: string) => `federation:view:claim:${subject}`;
const budgetKey = (window: number) => `federation:view:budget:${window}`;
const hostBudgetKey = (window: number, host: string) => `${budgetKey(window)}:${host}`;

const RUNNING = 'running';
const DONE = 'done';

export function countProfileView(
  work: ProfileViewWork,
  viewer: ProfileViewer,
  decision: ProfileViewDecision,
): void {
  metrics.incrementCounter('federation_profile_view_total', 1, {
    mode: config.federation.profileViewPolicy,
    work,
    viewer: viewer.signedIn ? 'signed_in' : viewer.crawler ? 'crawler' : 'signed_out',
    decision,
  });
}

/** The server a read of this actor goes to, as the per-host budget counts it. */
export function profileViewHost(actorUri: string): string {
  if (actorUri.startsWith('did:')) return 'atproto';
  try {
    return new URL(actorUri).hostname.toLowerCase() || 'unknown';
  } catch {
    return 'unknown';
  }
}

/**
 * Whether a view may start a read of `subject` now. A `run` holds the account's
 * claim until {@link finishViewRead}. `budget: false` takes the claim alone.
 * Never throws.
 */
export async function admitViewRead(input: {
  subject: string;
  host: string;
  viewer: ProfileViewer;
  budget?: boolean;
  now?: number;
}): Promise<ProfileViewDecision> {
  const { subject, host, viewer, now = Date.now() } = input;
  const budgeted = !viewer.signedIn && input.budget !== false;
  const { runningTtlMs, signedOutBudget } = MtnConfig.federation.profileView;
  const window = Math.floor(now / signedOutBudget.windowMs);
  const keys = [claimKey(subject), budgetKey(window), hostBudgetKey(window, host)];
  const withoutRedis: ProfileViewDecision = budgeted ? 'unavailable' : 'run';
  const client = getRedisClient();
  let claimed = false;
  let decision: ProfileViewDecision = withoutRedis;
  try {
    decision = await withRedisFallback<ProfileViewDecision>(
      client,
      async () => {
        const [claim, spent, spentOnHost] = (await client.mGet(
          budgeted ? keys : keys.slice(0, 1),
        )) as Array<string | null>;
        if (claim) return claim === RUNNING ? 'running' : 'cooling';
        if (budgeted) {
          if (Number(spentOnHost ?? 0) >= signedOutBudget.perHost) return 'over_host';
          if (Number(spent ?? 0) >= signedOutBudget.global) return 'over_global';
        }
        const taken = await client.set(keys[0], RUNNING, {
          condition: 'NX',
          expiration: { type: 'PX', value: runningTtlMs },
        });
        if (taken !== 'OK') return 'running';
        claimed = true;
        if (!budgeted) return 'run';
        // The counters were read before the claim; the increment is what holds
        // the bound when several views draw at once. A counter outlives its
        // window by one.
        const ttlSeconds = Math.ceil((signedOutBudget.windowMs * 2) / 1000);
        const draw = async (key: string): Promise<number> => {
          // A pipeline, never a MULTI (`utils/redisHelpers.ts`). The key is
          // created with its expiry first, so no counter can be left without one.
          const [, count] = await client
            .multi()
            .set(key, '0', { condition: 'NX', expiration: { type: 'EX', value: ttlSeconds } })
            .incr(key)
            .execAsPipeline();
          return Number(count);
        };
        if ((await draw(keys[2])) > signedOutBudget.perHost) return 'over_host';
        if ((await draw(keys[1])) > signedOutBudget.global) return 'over_global';
        return 'run';
      },
      withoutRedis,
      'profile-view:admit',
    );
  } catch (error) {
    logger.warn('[FedSync] could not admit a profile view', { error: String(error) });
  }
  // A claim whose read will not happen (refused, or the draw failed) is given back.
  if (claimed && decision !== 'run') await releaseViewClaim(keys[0]);
  return decision;
}

async function releaseViewClaim(key: string): Promise<void> {
  const client = getRedisClient();
  try {
    await withRedisFallback(
      client,
      async () => {
        await client.del(key);
      },
      undefined,
      'profile-view:release',
    );
  } catch (error) {
    logger.warn('[FedSync] could not release a profile view claim', { error: String(error) });
  }
}

/** The read a `run` started is over, successful or not: the cooldown begins. Never throws. */
export async function finishViewRead(subject: string): Promise<void> {
  const { cooldownMs } = MtnConfig.federation.profileView;
  const client = getRedisClient();
  try {
    await withRedisFallback(
      client,
      async () => {
        await client.setEx(claimKey(subject), Math.ceil(cooldownMs / 1000), DONE);
      },
      undefined,
      'profile-view:finish',
    );
  } catch (error) {
    logger.warn('[FedSync] could not finish a profile view', { error: String(error) });
  }
}

/** Whether a local account follows the actor; `false` when that cannot be read. */
export async function isFollowedHere(actorUri: string): Promise<boolean> {
  try {
    return await existsFollow({
      remoteActorUri: actorUri,
      direction: 'outbound',
      statuses: ['accepted'],
    });
  } catch (error) {
    logger.warn('[FedSync] could not read whether an account is followed', {
      error: String(error),
    });
    return false;
  }
}

/**
 * Start the follow-graph crawl a view asks for, off the request path: of a
 * profile (`graph_profile`) for a followed account, of its connections for a
 * followed account or a signed-in viewer. The crawl keeps its own daily
 * cooldown and lease. A crawler's view starts none.
 */
export function crawlGraphForView(
  actor: Parameters<typeof crawlRemoteGraphInBackground>[0],
  work: 'graph_profile' | 'graph_connections',
  viewer: ProfileViewer,
): void {
  if (viewer.crawler) {
    countProfileView(work, viewer, 'crawler');
    return;
  }
  const mode = config.federation.profileViewPolicy;
  if (mode !== 'enforce') crawlRemoteGraphInBackground(actor);
  if (mode === 'off') return;
  const requested = work === 'graph_connections' && viewer.signedIn;
  void (async () => {
    const allowed = requested || (await isFollowedHere(actor.uri));
    countProfileView(work, viewer, allowed ? 'run' : 'not_requested');
    if (allowed && mode === 'enforce') crawlRemoteGraphInBackground(actor);
  })();
}
