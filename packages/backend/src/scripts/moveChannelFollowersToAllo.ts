/**
 * ONE-SHOT: follow the moved channel on Allo for the people who followed it on Mention
 * (Allo ADR 0004 §8, the owner's decision of 2026-12-14).
 *
 * After `moveChannelToAllo` moved the channel's posts, its followers on Mention are not yet
 * followers on Allo. This follows the Allo channel for each of them who is a person of
 * Oxy's own (a local, personal account); a federated follower, an organization or other
 * non-personal account, an agent or automated account, and the channel account itself are
 * skipped and reported. Following is an ordinary Oxy follow in Mention, so the followers
 * are read from Oxy's graph.
 *
 * Two passes, each its own run, each writing a JSON report (`--report`, else
 * `channel-followers-<mode>-<time>.json`):
 *
 *  1. `--mode=plan` (the default): reads the channel account's followers from Oxy and says
 *     who would follow on Allo and who is skipped and why. Writes nothing, calls no Allo.
 *  2. `--mode=apply --confirm=moveChannelFollowersToAllo --allo-api-url=…`: for each
 *     eligible follower, reads the Allo channel AS that person and follows it unless they
 *     already do. IDEMPOTENT: Allo answers a repeated follow unchanged, and a follower who
 *     already follows is reported as such and not followed again.
 *
 * Mention calls Allo as itself, acting for EACH follower themselves (Oxy ADR 0066
 * `actingFor` with no requester, declared in Oxy's first-party registry: Mention → Allo,
 * write). Oxy verifies live that the account is an active personal account and records the
 * use for that person, with the declaration's purpose. Allo takes it only on
 * `GET /v1/channels/:id` and on `POST /v1/channels/:id/follow` for the person themselves.
 * No session, token or secret of anyone's is used.
 *
 * Each follower is logged as one `[moveChannelFollowersToAllo] follower` line (its place,
 * status and reason, never an id) and the run as one `[moveChannelFollowersToAllo] complete`
 * line with the counts: what `run-channel-move.yml` collects from CloudWatch.
 *
 * ROLLBACK: each follower can unfollow on Allo; nothing in Mention is changed.
 */

import { writeFile } from 'node:fs/promises';
import { stripHandlePrefix } from '@mention/shared-types/handle';
import type { ServiceHttpClient } from '@oxy.so/core/server';
import { connectPostgres } from '../db/postgres';
import { getServiceOxyClient } from '../utils/oxyHelpers';
import { resolveUserSummaries } from '../services/posts/PostHydrationService';
import { closeAdminScriptResources, registerAdminScriptServices } from './lib/adminScriptLifecycle';
import { logger } from '../utils/logger';
import { assertAdminMutationAllowed } from './lib/adminScriptSafety';
import { parseScriptArgs } from './lib/scriptArgs';
import { ALLO_APPLICATION_ID, alloHandleFrom, EXIT_INCOMPLETE } from './moveChannelToAllo';

const SCRIPT_NAME = 'moveChannelFollowersToAllo';

/** How many followers one page of Oxy's graph read holds. */
const FOLLOWERS_PAGE = 100;

export type FollowersMode = 'plan' | 'apply';

/** A follower of the channel account as Oxy's graph returns them. */
export interface SourceFollower {
  id: string;
  type?: string;
  kind?: string;
  isFederated?: boolean;
}

export type FollowerStatus = 'pending' | 'skipped' | 'already' | 'followed' | 'failed';

export interface FollowerPlan {
  followerId: string;
  status: FollowerStatus;
  /** Why it was skipped or failed. */
  reason?: string;
  /** Apply: Allo took the follow as a request (a private channel; never for the moved one). */
  requested?: boolean;
}

/** The viewer's side of an Allo channel, as Allo answers it. */
export interface AlloFollowState {
  following: boolean;
  requested: boolean;
}

/** Allo's channel API, acting for one follower themselves. */
export interface AlloFollowClient {
  viewer(followerId: string, alloHandle: string): Promise<AlloFollowState>;
  follow(followerId: string, alloHandle: string): Promise<AlloFollowState>;
}

export interface FollowersTarget {
  channelOxyUserId: string;
  alloHandle: string;
}

export interface FollowersDeps {
  listFollowers(channelOxyUserId: string): Promise<SourceFollower[]>;
  allo?: AlloFollowClient;
}

export interface FollowersReport {
  mode: FollowersMode;
  channelOxyUserId: string;
  alloHandle: string;
  startedAt: string;
  finishedAt?: string;
  followersRead: number;
  eligible: number;
  skipped: number;
  alreadyFollowing: number;
  followed: number;
  failed: number;
  followers: FollowerPlan[];
}

/** Why `follower` cannot be followed for on Allo, or null when it can. */
export function skipReasonOf(follower: SourceFollower, channelOxyUserId: string): string | null {
  if (follower.id === channelOxyUserId) return 'the channel account itself';
  if (follower.isFederated || follower.type === 'federated') return 'a federated account';
  if (follower.type !== undefined && follower.type !== 'local') {
    return `a ${follower.type} account, not a person's`;
  }
  if (follower.kind !== undefined && follower.kind !== 'personal') {
    return `a ${follower.kind} account, not a person's`;
  }
  return null;
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export async function moveChannelFollowersToAllo(
  mode: FollowersMode,
  target: FollowersTarget,
  deps: FollowersDeps,
): Promise<FollowersReport> {
  const report: FollowersReport = {
    mode,
    channelOxyUserId: target.channelOxyUserId,
    alloHandle: target.alloHandle,
    startedAt: new Date().toISOString(),
    followersRead: 0,
    eligible: 0,
    skipped: 0,
    alreadyFollowing: 0,
    followed: 0,
    failed: 0,
    followers: [],
  };
  if (mode === 'apply' && !deps.allo) throw new Error('apply needs the Allo client');

  const seen = new Set<string>();
  const followers = (await deps.listFollowers(target.channelOxyUserId)).filter((follower) => {
    if (!follower.id || seen.has(follower.id)) return false;
    seen.add(follower.id);
    return true;
  });
  report.followersRead = followers.length;

  for (const follower of followers) {
    const reason = skipReasonOf(follower, target.channelOxyUserId);
    if (reason) {
      report.skipped += 1;
      report.followers.push({ followerId: follower.id, status: 'skipped', reason });
      continue;
    }
    report.eligible += 1;
    if (mode === 'plan' || !deps.allo) {
      report.followers.push({ followerId: follower.id, status: 'pending' });
      continue;
    }
    try {
      const before = await deps.allo.viewer(follower.id, target.alloHandle);
      if (before.following) {
        report.alreadyFollowing += 1;
        report.followers.push({ followerId: follower.id, status: 'already' });
        continue;
      }
      const after = await deps.allo.follow(follower.id, target.alloHandle);
      if (!after.following && !after.requested) {
        throw new Error('Allo answered the follow without following');
      }
      report.followed += 1;
      report.followers.push({
        followerId: follower.id,
        status: 'followed',
        ...(after.requested && !after.following ? { requested: true } : {}),
      });
    } catch (error) {
      report.failed += 1;
      report.followers.push({
        followerId: follower.id,
        status: 'failed',
        reason: errorText(error),
      });
    }
  }

  report.finishedAt = new Date().toISOString();
  return report;
}

/** The log line of one follower: its place, status and reason, never its id. */
export function followerLineOf(plan: FollowerPlan, position: number) {
  return {
    position,
    status: plan.status,
    ...(plan.reason ? { reason: plan.reason } : {}),
    ...(plan.requested ? { requested: true } : {}),
  };
}

/** The viewer state in an Allo channel answer (`{ channel: { viewer } }`). */
function stateOf(json: unknown): AlloFollowState {
  const outer = (json ?? {}) as { channel?: { viewer?: Partial<AlloFollowState> } };
  const viewer = outer.channel?.viewer;
  if (!viewer || typeof viewer.following !== 'boolean') {
    throw new Error('Allo answered no viewer state');
  }
  return { following: viewer.following, requested: viewer.requested === true };
}

/**
 * Allo's channel API acting for one follower at a time: `fetchFor(followerId)` is a fetch
 * that carries Mention's service token acting for that person (`createServiceClient`).
 */
export function createAlloFollowClient(options: {
  baseUrl: string;
  fetchFor: (followerId: string) => typeof fetch;
}): AlloFollowClient {
  const base = options.baseUrl.replace(/\/+$/, '');

  async function call(followerId: string, method: 'GET' | 'POST', path: string) {
    const response = await options.fetchFor(followerId)(`${base}${path}`, {
      method,
      headers: { Accept: 'application/json' },
      redirect: 'error',
      signal: AbortSignal.timeout(60_000),
    });
    const text = await response.text();
    let json: unknown = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      json = null;
    }
    if (response.status !== 200) {
      const code = ((json ?? {}) as { error?: { code?: string } }).error?.code ?? 'unknown';
      throw new Error(
        `${method} ${path.replace(/\/v1\/channels\/[^/]+/, '/v1/channels/:handle')}: Allo answered ${response.status} (${code})`,
      );
    }
    return stateOf(json);
  }

  return {
    viewer: (followerId, alloHandle) =>
      call(followerId, 'GET', `/v1/channels/${encodeURIComponent(alloHandle)}`),
    follow: (followerId, alloHandle) =>
      call(followerId, 'POST', `/v1/channels/${encodeURIComponent(alloHandle)}/follow`),
  };
}

/** Every follower of `channelOxyUserId` in Oxy's graph, page by page. */
async function listFollowers(channelOxyUserId: string): Promise<SourceFollower[]> {
  const follows = getServiceOxyClient().follows;
  const all: SourceFollower[] = [];
  for (let offset = 0; ; ) {
    const page = await follows.followers(channelOxyUserId, { limit: FOLLOWERS_PAGE, offset });
    for (const user of page.followers) {
      const row = user as { id?: string; type?: string; kind?: string; isFederated?: boolean };
      if (!row.id) continue;
      all.push({
        id: row.id,
        ...(row.type ? { type: row.type } : {}),
        ...(row.kind ? { kind: row.kind } : {}),
        ...(row.isFederated ? { isFederated: true } : {}),
      });
    }
    if (!page.hasMore || page.followers.length === 0) return all;
    offset += page.followers.length;
  }
}

async function main(): Promise<number> {
  const args = parseScriptArgs([
    'mode',
    'confirm',
    'channel-oxy-user-id',
    'channel-username',
    'allo-handle',
    'allo-api-url',
    'report',
  ]);
  const mode = (args.mode ?? 'plan') as FollowersMode;
  if (!['plan', 'apply'].includes(mode)) throw new Error('--mode is plan or apply');
  const channelOxyUserId = (args['channel-oxy-user-id'] ?? '').trim();
  const channelUsername = stripHandlePrefix(args['channel-username'] ?? '');
  if (!channelOxyUserId || !channelUsername) {
    throw new Error('--channel-oxy-user-id and --channel-username are required');
  }
  const alloHandle = args['allo-handle']?.trim() || alloHandleFrom(channelUsername);
  if (!/^[a-z0-9_]{3,32}$/.test(alloHandle))
    throw new Error('--allo-handle must match ^[a-z0-9_]{3,32}$');
  const reportPath = args.report?.trim() || `channel-followers-${mode}-${Date.now()}.json`;

  assertAdminMutationAllowed({ scriptName: SCRIPT_NAME, dryRun: mode === 'plan' });

  const transports = new Map<string, ServiceHttpClient>();
  let allo: AlloFollowClient | undefined;
  if (mode === 'apply') {
    const baseUrl = (args['allo-api-url'] ?? '').trim();
    if (!/^https?:\/\//.test(baseUrl))
      throw new Error('--allo-api-url is required with --mode=apply');
    allo = createAlloFollowClient({
      baseUrl,
      fetchFor: (followerId) => {
        let transport = transports.get(followerId);
        if (!transport) {
          transport = getServiceOxyClient().createServiceClient({
            baseURL: baseUrl,
            audience: `oxy-service:${ALLO_APPLICATION_ID}`,
            actingFor: { accountId: followerId },
          });
          transports.set(followerId, transport);
        }
        return transport.fetch;
      },
    });
  }

  await connectPostgres();
  await registerAdminScriptServices();
  try {
    const summary = (await resolveUserSummaries([channelOxyUserId])).get(channelOxyUserId);
    if (summary?.user?.username !== channelUsername) {
      throw new Error(
        `account ${channelOxyUserId} is @${summary?.user?.username ?? '?'}, not @${channelUsername}`,
      );
    }
    const report = await moveChannelFollowersToAllo(
      mode,
      { channelOxyUserId, alloHandle },
      { listFollowers, ...(allo ? { allo } : {}) },
    );
    await writeFile(reportPath, `${JSON.stringify(report, null, 2)}\n`);
    report.followers.forEach((plan, index) => {
      logger.info('[moveChannelFollowersToAllo] follower', followerLineOf(plan, index + 1));
    });
    const { followers: _followers, ...summaryLine } = report;
    logger.info('[moveChannelFollowersToAllo] complete', { ...summaryLine, report: reportPath });
    return report.failed > 0 ? EXIT_INCOMPLETE : 0;
  } finally {
    for (const transport of transports.values()) transport.dispose();
    await closeAdminScriptResources();
  }
}

if (require.main === module) {
  main()
    .then((code) => process.exit(code))
    .catch((error) => {
      logger.error('[moveChannelFollowersToAllo] failed', { reason: errorText(error) });
      process.exit(1);
    });
}
