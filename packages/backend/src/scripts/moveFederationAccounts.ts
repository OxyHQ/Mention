/**
 * One-shot: send the ActivityPub `Move` for local accounts whose actor now lives
 * on another domain (docs/mention-org-domain-move.md: mention.earth lapses, so
 * every account moves to mention.org).
 *
 * WHAT A MOVE IS. `Move { actor: old, object: old, target: new }`, delivered to
 * the old actor's followers, signed with the OLD actor's key. A follower's server
 * fetches `target`, checks that it lists the old actor in `alsoKnownAs`, and
 * moves the follow. Only followers move: who our people follow, their posts, likes
 * and boosts stay behind (the cost the owner accepted, 2026-11-30).
 *
 * RUN IT ON THE OLD IDENTITY (`FEDERATION_DOMAIN=mention.earth`). The delivery is
 * signed with the key that deployment holds, which is the one remote servers know.
 * Run on the new identity it would sign as mention.org, and no server would accept
 * it. The script refuses to run when the target domain is its own.
 *
 * ORDER. 1. the new identity serves each target actor, with the old one in
 * `alsoKnownAs` (`FEDERATION_ALSO_KNOWN_AS_DOMAIN`); 2. this script; 3. only then
 * set `FEDERATION_MOVED_TO_DOMAIN` on the old identity so its actors publish
 * `movedTo`. Step 1 is checked here: an account whose target actor is not served,
 * or does not list the old actor, is skipped (`targetNotReady`) rather than sent a
 * Move every server would refuse.
 *
 * SAFETY, the same as `announceFederationHandles.ts`:
 *  1. `--dry-run` defaults to `true`: it checks and counts, sends nothing.
 *  2. `assertAdminMutationAllowed` refuses a sending run until the operator names
 *     the script back.
 *  3. Claim each Move atomically in Redis before enqueueing. A claim without
 *     a completion record requires reconciliation; reruns never resend it.
 *  4. Paced: `--batch-size` accounts per batch, `--pause-ms` between batches, none
 *     while the delivery queue holds more than `--max-delivery-backlog` jobs.
 *     Mastodon allows a move once per 30 days per account, so a wrong send cannot
 *     be repeated: use `--dry-run` and a QA account (`--accounts=<name>`) first.
 *  5. One run at a time (a Redis lock); a sending run without Redis is refused.
 *  6. `--max-runtime-ms` stops it between batches with exit 75 (run it again).
 *  7. Set `--log-path` to preserve the account decisions as JSON Lines.
 *
 *   bun packages/backend/dist/src/scripts/moveFederationAccounts.js --target-domain=mention.org \
 *     --accounts=<qa-user>
 *   bun packages/backend/dist/src/scripts/moveFederationAccounts.js --dry-run=false \
 *     --confirm=moveFederationAccounts --target-domain=mention.org --accounts=<qa-user>
 */

import { once } from 'node:events';
import { randomUUID } from 'node:crypto';
import { open } from 'node:fs/promises';
import {
  INSTANCE_ACTOR_USERNAME,
  createUrlBuilders,
  isSameFederationHost,
  normalizeActorUsername,
} from '@oxy.so/federation';
import { ALL_HANDLE_DOMAIN_ACCOUNTS, config } from '../config';
import { moveIntentKey } from '../services/federation/federationMoveIntent';
import {
  hasRemoteFollowers,
  pageLocalUsersWithRemoteFollowers,
  remoteFollowerHostCounts,
} from '../db/federation/followRepository';
import { connectPostgres } from '../db/postgres';
import { logger } from '../utils/logger';
import { getRedisClient, type RedisClientType } from '../utils/redis';
import { sleep as realSleep } from '../utils/sleep';
import { closeAdminScriptResources } from './lib/adminScriptLifecycle';
import { assertAdminMutationAllowed } from './lib/adminScriptSafety';
import { parseScriptArgs, type ScriptArgs } from './lib/scriptArgs';
import { EXIT_BACKFILL_STOPPED } from './lib/backfillThrottle';
import {
  ANNOUNCE_ARGS,
  type AnnounceOptions,
  announceOptionsFromArgs,
} from './announceFederationHandles';

export const SCRIPT_NAME = 'moveFederationAccounts';

/** Hash: Oxy user id → the target actor URI whose Move was last sent. */
export const MOVES_SENT_KEY = 'ap:federation-move:sent';
const RUN_LOCK_KEY = 'ap:federation-move:lock';
const RUN_LOCK_TTL_SECONDS = 60 * 60;
const FOLLOWED_PAGE = 500;
const REDIS_READY_TIMEOUT_MS = 30_000;
const ACTIVITY_STREAMS = 'https://www.w3.org/ns/activitystreams';

export type MoveOptions = AnnounceOptions;

export interface MoveStore {
  all(): Promise<Map<string, string>>;
  intents(): Promise<Map<string, string>>;
  claim(oxyUserId: string, targetActorUri: string): Promise<boolean>;
  set(oxyUserId: string, targetActorUri: string): Promise<void>;
  lock(): Promise<boolean>;
  unlock(): Promise<void>;
}

export interface MoveDependencies {
  /** This deployment's own actor domain (the OLD identity). */
  actorDomain: string;
  /** The domain the actors move to. */
  targetDomain: string;
  /** Usernames to move, or `all`. */
  accounts: typeof ALL_HANDLE_DOMAIN_ACCOUNTS | ReadonlySet<string>;
  store: MoveStore;
  followedLocalIdPages(): AsyncIterable<string[]>;
  resolveListedAccount(
    username: string,
  ): Promise<{ oxyUserId: string; hasRemoteFollowers: boolean } | null>;
  usernamesFor(oxyUserIds: readonly string[]): Promise<Map<string, string>>;
  remoteFollowerHosts(oxyUserId: string): Promise<Record<string, number>>;
  isSharingEnabled(oxyUserId: string): Promise<boolean>;
  /** Whether the target actor is served AND lists the old actor in `alsoKnownAs`. */
  targetReady(username: string, oldActorUri: string, targetActorUri: string): Promise<boolean>;
  /** Queue the Move to the account's followers, signed as the old actor. */
  sendMove(oxyUserId: string, username: string, activity: Record<string, unknown>): Promise<void>;
  deliveryBacklog(): Promise<number | null>;
  sleep(ms: number): Promise<void>;
  now(): number;
  logAccount(event: MoveAccountEvent): Promise<void>;
}

interface MoveAccountEvent {
  status:
    | 'unresolvable'
    | 'noRemoteFollowers'
    | 'alreadyMoved'
    | 'sharingOff'
    | 'targetNotReady'
    | 'wouldMove'
    | 'claimed'
    | 'queued'
    | 'uncertain';
  username?: string;
  oxyUserId?: string;
  from?: string;
  to?: string;
  remoteFollowers?: number;
  followerHosts?: Record<string, number>;
}

export interface MoveResult {
  candidates: number;
  moved: number;
  wouldMove: number;
  alreadyMoved: number;
  sharingOff: number;
  /** The target actor is not served, or does not list the old actor: nothing sent. */
  targetNotReady: number;
  unresolvable: number;
  noRemoteFollowers: number;
  failed: number;
  uncertain: number;
  stopped: boolean;
}

/** The deterministic Move for one account: same bytes however often it is queued. */
export function buildMoveActivity(
  actorDomain: string,
  targetDomain: string,
  username: string,
): Record<string, unknown> {
  const oldActor = createUrlBuilders(actorDomain).actor(username);
  const target = createUrlBuilders(targetDomain).actor(username);
  return {
    '@context': ACTIVITY_STREAMS,
    id: `${oldActor}#moves/${targetDomain}`,
    type: 'Move',
    actor: oldActor,
    object: oldActor,
    target,
  };
}

function targetActorUri(deps: MoveDependencies, username: string): string {
  return createUrlBuilders(deps.targetDomain).actor(username);
}

async function collectCandidates(deps: MoveDependencies, result: MoveResult): Promise<string[]> {
  const ids = new Set<string>();
  if (deps.accounts === ALL_HANDLE_DOMAIN_ACCOUNTS) {
    for await (const page of deps.followedLocalIdPages()) for (const id of page) ids.add(id);
  } else {
    for (const username of deps.accounts) {
      const account = await deps.resolveListedAccount(username);
      if (account === null) {
        result.unresolvable += 1;
        await deps.logAccount({ status: 'unresolvable', username });
      } else if (!account.hasRemoteFollowers) {
        result.noRemoteFollowers += 1;
        await deps.logAccount({ status: 'noRemoteFollowers', username, remoteFollowers: 0 });
      } else ids.add(account.oxyUserId);
    }
  }
  return [...ids];
}

async function waitForDeliveryRoom(
  deps: MoveDependencies,
  options: MoveOptions,
  deadline: number,
): Promise<boolean> {
  for (;;) {
    const backlog = await deps.deliveryBacklog();
    if (backlog === null || backlog <= options.maxDeliveryBacklog) return true;
    if (deps.now() + options.backlogPollMs >= deadline) return false;
    logger.info(`[${SCRIPT_NAME}] delivery queue is full; waiting`, { backlog });
    await deps.sleep(options.backlogPollMs);
  }
}

async function moveBatch(
  ids: readonly string[],
  recorded: Map<string, string>,
  intents: Map<string, string>,
  deps: MoveDependencies,
  options: MoveOptions,
  result: MoveResult,
): Promise<void> {
  const usernames = await deps.usernamesFor(ids);
  for (const id of ids) {
    const username = normalizeActorUsername(usernames.get(id) ?? '');
    if (!username || username === INSTANCE_ACTOR_USERNAME) {
      result.unresolvable += 1;
      await deps.logAccount({ status: 'unresolvable', oxyUserId: id });
      continue;
    }
    const target = targetActorUri(deps, username);
    const oldActor = createUrlBuilders(deps.actorDomain).actor(username);
    const followerHosts = await deps.remoteFollowerHosts(id);
    const account = {
      username,
      oxyUserId: id,
      from: oldActor,
      to: target,
      remoteFollowers: Object.values(followerHosts).reduce((sum, n) => sum + n, 0),
      followerHosts,
    };
    const recordedTarget = recorded.get(id);
    if (recordedTarget && new URL(recordedTarget).host === deps.targetDomain) {
      result.alreadyMoved += 1;
      await deps.logAccount({ ...account, status: 'alreadyMoved' });
      continue;
    }
    if (intents.has(id)) {
      result.uncertain += 1;
      await deps.logAccount({ ...account, status: 'uncertain' });
      continue;
    }
    if (!account.remoteFollowers) {
      result.noRemoteFollowers += 1;
      await deps.logAccount({ ...account, status: 'noRemoteFollowers' });
      continue;
    }
    if (!(await deps.isSharingEnabled(id))) {
      result.sharingOff += 1;
      await deps.logAccount({ ...account, status: 'sharingOff' });
      continue;
    }
    if (!(await deps.targetReady(username, oldActor, target))) {
      result.targetNotReady += 1;
      await deps.logAccount({ ...account, status: 'targetNotReady' });
      logger.warn(`[${SCRIPT_NAME}] target actor is not ready; nothing sent`, {
        username,
        target,
      });
      continue;
    }
    if (options.dryRun) {
      result.wouldMove += 1;
      await deps.logAccount({ ...account, status: 'wouldMove' });
      continue;
    }
    if (!(await deps.store.claim(id, target))) {
      result.uncertain += 1;
      await deps.logAccount({ ...account, status: 'uncertain' });
      continue;
    }
    await deps.logAccount({ ...account, status: 'claimed' });
    try {
      await deps.sendMove(
        id,
        username,
        buildMoveActivity(deps.actorDomain, deps.targetDomain, username),
      );
      await deps.store.set(id, target);
    } catch (error) {
      result.failed += 1;
      await deps.logAccount({ ...account, status: 'uncertain' });
      logger.warn(`[${SCRIPT_NAME}] queue outcome requires reconciliation`, {
        oxyUserId: id,
        reason: error instanceof Error ? error.message : String(error),
      });
      continue;
    }
    recorded.set(id, target);
    result.moved += 1;
    await deps.logAccount({ ...account, status: 'queued' });
  }
}

/** Send the Move for every selected account that has not been moved yet. */
export async function moveFederationAccounts(
  options: MoveOptions,
  deps: MoveDependencies,
): Promise<MoveResult> {
  if (isSameFederationHost(deps.targetDomain, deps.actorDomain)) {
    throw new Error(
      `[${SCRIPT_NAME}] the target domain ${deps.targetDomain} is this deployment's own actor domain; run it on the OLD identity`,
    );
  }
  const result: MoveResult = {
    candidates: 0,
    moved: 0,
    wouldMove: 0,
    alreadyMoved: 0,
    sharingOff: 0,
    targetNotReady: 0,
    unresolvable: 0,
    noRemoteFollowers: 0,
    failed: 0,
    uncertain: 0,
    stopped: false,
  };
  if (!options.dryRun && !(await deps.store.lock())) {
    throw new Error(`[${SCRIPT_NAME}] another run is in progress (${RUN_LOCK_KEY})`);
  }
  try {
    const deadline = deps.now() + options.maxRuntimeMs;
    const recorded = await deps.store.all();
    const intents = await deps.store.intents();
    const candidates = await collectCandidates(deps, result);
    result.candidates = candidates.length;
    for (let start = 0; start < candidates.length; start += options.batchSize) {
      if (start > 0 && options.pauseMs > 0) await deps.sleep(options.pauseMs);
      if (deps.now() >= deadline || !(await waitForDeliveryRoom(deps, options, deadline))) {
        result.stopped = true;
        break;
      }
      await moveBatch(
        candidates.slice(start, start + options.batchSize),
        recorded,
        intents,
        deps,
        options,
        result,
      );
    }
  } finally {
    if (!options.dryRun) await deps.store.unlock();
  }
  logger.info(`[${SCRIPT_NAME}] complete`, {
    dryRun: options.dryRun,
    actorDomain: deps.actorDomain,
    targetDomain: deps.targetDomain,
    ...result,
  });
  return result;
}

/** The record of sent moves in Redis. */
export function redisMoveStore(
  redis: RedisClientType,
  sourceDomain: string,
  targetDomain: string,
): MoveStore {
  const intentKey = moveIntentKey(sourceDomain, targetDomain);
  const lockToken = randomUUID();
  return {
    all: async () => new Map(Object.entries(await redis.hGetAll(MOVES_SENT_KEY))),
    intents: async () => new Map(Object.entries(await redis.hGetAll(intentKey))),
    claim: async (id, target) => Boolean(await redis.hSetNX(intentKey, id, target)),
    set: async (oxyUserId, targetActorUri) => {
      await redis.hSet(MOVES_SENT_KEY, oxyUserId, targetActorUri);
    },
    lock: async () =>
      (await redis.set(RUN_LOCK_KEY, lockToken, {
        NX: true,
        EX: RUN_LOCK_TTL_SECONDS,
      })) === 'OK',
    unlock: async () => {
      await redis.eval(
        'if redis.call("GET", KEYS[1]) == ARGV[1] then return redis.call("DEL", KEYS[1]) end',
        { keys: [RUN_LOCK_KEY], arguments: [lockToken] },
      );
    },
  };
}

/** `--target-domain` and `--accounts`; both are required. */
export function moveSelectionFromArgs(args: ScriptArgs<'target-domain' | 'accounts'>): {
  targetDomain: string;
  accounts: typeof ALL_HANDLE_DOMAIN_ACCOUNTS | ReadonlySet<string>;
} {
  const targetDomain = (args['target-domain'] ?? '').trim().toLowerCase();
  if (!/^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/.test(targetDomain)) {
    throw new Error(
      `[${SCRIPT_NAME}] --target-domain must be a domain name, got "${targetDomain}"`,
    );
  }
  const raw = (args.accounts ?? '').trim().toLowerCase();
  if (!raw) {
    throw new Error(
      `[${SCRIPT_NAME}] --accounts is required: usernames, comma-separated, or "all"`,
    );
  }
  if (raw === ALL_HANDLE_DOMAIN_ACCOUNTS)
    return { targetDomain, accounts: ALL_HANDLE_DOMAIN_ACCOUNTS };
  const names = raw
    .split(',')
    .map((name) => normalizeActorUsername(name.trim()))
    .filter(Boolean);
  if (names.includes(ALL_HANDLE_DOMAIN_ACCOUNTS)) {
    throw new Error(`[${SCRIPT_NAME}] "all" cannot be listed beside usernames`);
  }
  return { targetDomain, accounts: new Set(names) };
}

/** Whether a fetched actor document lists `oldActorUri` in `alsoKnownAs` and names itself `targetActorUri`. */
export function actorListsAlias(
  document: unknown,
  targetActorUri: string,
  oldActorUri: string,
): boolean {
  if (typeof document !== 'object' || document === null) return false;
  const actor = document as { id?: unknown; alsoKnownAs?: unknown };
  if (actor.id !== targetActorUri) return false;
  const aliases = Array.isArray(actor.alsoKnownAs) ? actor.alsoKnownAs : [actor.alsoKnownAs];
  return aliases.includes(oldActorUri);
}

/** The production dependencies. Imported lazily so the suites load none of them. */
async function productionDependencies(
  redis: RedisClientType,
  selection: ReturnType<typeof moveSelectionFromArgs>,
  logAccount: MoveDependencies['logAccount'],
): Promise<MoveDependencies> {
  const [
    { deliveryService },
    { resolveOxyUser, AP_CONTENT_TYPE },
    { isFediverseSharingEnabled },
    lookup,
    queues,
    core,
  ] = await Promise.all([
    import('../connectors/activitypub/delivery.service.js'),
    import('../connectors/activitypub/constants.js'),
    import('../services/federation/fediverseSharing.js'),
    import('../utils/oxyUserLookup.js'),
    import('../queue/queues.js'),
    import('@oxy.so/core/server'),
  ]);
  return {
    actorDomain: config.federation.actorDomain,
    targetDomain: selection.targetDomain,
    accounts: selection.accounts,
    store: redisMoveStore(redis, config.federation.actorDomain, selection.targetDomain),
    logAccount,
    async *followedLocalIdPages() {
      let after = '';
      for (;;) {
        const ids = await pageLocalUsersWithRemoteFollowers(after, FOLLOWED_PAGE);
        if (ids.length === 0) return;
        after = ids[ids.length - 1];
        yield ids;
      }
    },
    async resolveListedAccount(username) {
      const user = await resolveOxyUser(username);
      const oxyUserId = user ? String(user.id ?? user._id ?? '') : '';
      if (!oxyUserId) return null;
      return { oxyUserId, hasRemoteFollowers: await hasRemoteFollowers(oxyUserId) };
    },
    remoteFollowerHosts: (oxyUserId) => remoteFollowerHostCounts(oxyUserId),
    async usernamesFor(oxyUserIds) {
      const found = await lookup.lookupOxyUsers(oxyUserIds, 'federation.move');
      const usernames = new Map<string, string>();
      for (const user of found.found) {
        const id = String(user.id ?? user._id ?? '');
        if (id && user.username) usernames.set(id, user.username);
      }
      return usernames;
    },
    isSharingEnabled: (oxyUserId) => isFediverseSharingEnabled(oxyUserId),
    async targetReady(_username, oldActorUri, targetUri) {
      try {
        const { response, status } = await core.safeFetch(targetUri, {
          redirect: 'manual',
          method: 'GET',
          headers: { Accept: AP_CONTENT_TYPE },
          headersTimeoutMs: 10_000,
        });
        if (status !== 200) {
          response.destroy();
          return false;
        }
        const chunks: Buffer[] = [];
        let size = 0;
        for await (const chunk of response) {
          size += (chunk as Buffer).length;
          if (size > 256 * 1024) {
            response.destroy();
            return false;
          }
          chunks.push(chunk as Buffer);
        }
        return actorListsAlias(
          JSON.parse(Buffer.concat(chunks).toString('utf8')),
          targetUri,
          oldActorUri,
        );
      } catch {
        return false;
      }
    },
    sendMove: (oxyUserId, username, activity) =>
      deliveryService.deliverToFollowers(activity, oxyUserId, username),
    async deliveryBacklog() {
      const queue = queues.getDeliveryQueue();
      return queue ? await queue.getWaitingCount() : null;
    },
    sleep: (ms) => realSleep(ms),
    now: () => Date.now(),
  };
}

async function main(): Promise<number> {
  const args = parseScriptArgs([...ANNOUNCE_ARGS, 'target-domain', 'accounts', 'log-path']);
  const options = announceOptionsFromArgs(args);
  const selection = moveSelectionFromArgs(args);
  assertAdminMutationAllowed({ scriptName: SCRIPT_NAME, dryRun: options.dryRun });
  await connectPostgres();
  const redis = getRedisClient();
  if (!redis.isReady) {
    await once(redis, 'ready', { signal: AbortSignal.timeout(REDIS_READY_TIMEOUT_MS) });
  }
  const path = args['log-path']?.trim() || 'move-federation-accounts.jsonl';
  const log = await open(path, 'a', 0o600);
  try {
    logger.info(`[${SCRIPT_NAME}] starting`, {
      ...options,
      targetDomain: selection.targetDomain,
      path,
    });
    const result = await moveFederationAccounts(
      options,
      await productionDependencies(redis, selection, async (event) => {
        const entry = { at: new Date().toISOString(), dryRun: options.dryRun, ...event };
        await log.appendFile(`${JSON.stringify(entry)}\n`);
        await log.sync();
        logger.info(`[${SCRIPT_NAME}] account`, entry);
      }),
    );
    if (result.failed > 0 || result.uncertain > 0) return 1;
    return result.stopped ? EXIT_BACKFILL_STOPPED : 0;
  } finally {
    await log.close();
  }
}

if (require.main === module) {
  main()
    .then(async (code) => {
      await closeAdminScriptResources();
      process.exit(code);
    })
    .catch(async (error) => {
      logger.error(`[${SCRIPT_NAME}] failed`, {
        reason: error instanceof Error ? error.message : 'unknown',
      });
      await closeAdminScriptResources().catch(() => undefined);
      process.exit(1);
    });
}
