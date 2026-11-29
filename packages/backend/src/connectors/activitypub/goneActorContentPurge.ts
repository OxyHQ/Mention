/**
 * Remove what Mention still holds of remote accounts that were DELETED at their
 * origin. A self-delete or a 410 tombstones the actor
 * (`federated_actors.suspended`) and leaves its posts public.
 *
 * Irreversible, so every condition is checked again at purge time and anything
 * uncertain is kept:
 *
 *  - `suspended` alone proves nothing (a refresh writes it from the actor
 *    document's own `suspended`, which a server can lift), so the origin must
 *    answer for the actor NOW with `410 Gone` or a `Tombstone` naming it. A 404,
 *    a refusal, a 5xx, a redirect, a timeout or an unreadable body keeps
 *    everything;
 *  - the actor row must have been untouched for a minimum age, so one bad answer
 *    cannot tombstone and purge in the same hour;
 *  - an actor recorded as moved is left alone;
 *  - the account behind the actor, and every author of a post, must be provably
 *    remote (`remoteAccountClassifier`): a Move points an old actor's posts at a
 *    person here. Oxy hides the account it archived for a gone actor from every
 *    read, so for that one account the proof is Oxy accepting the actor-gone
 *    report again, which it does only for a federated account with one source. A
 *    dry run cannot ask (the report is a write) and counts such actors apart;
 *  - a post another transport also delivered stays;
 *  - only the actor's own posts go, each judged by these rules: no reply leaves
 *    with the post it answers, whoever wrote it. (Boosts of a removed post go
 *    with it, as in any deletion.)
 *
 * Posts are found through `posts_federation_actor_author_idx`, and the legacy
 * ones stored with no actor URI through their author's index — never a walk of
 * `posts`. A legacy row with neither an actor URI nor an author is not reached.
 */

import { assertSafePublicUrl } from '@oxy.so/core/server';
import { and, asc, count, eq, gt, inArray, isNull, lte, ne, sql } from 'drizzle-orm';
import { reportFederatedActorGone } from '../identity';
import { primaryApType } from './apSchemas';
import { AP_CONTENT_TYPE, isBlockedDomain } from './constants';
import { actorlessPostOfActorSql, asRecord, signedFetch } from './helpers';
import { isOwnActorUri } from './ownDomain';
import { getDb } from '../../db/postgres';
import { federatedActors } from '../../db/schema/federation';
import { postAuthorships, postTransportCopies } from '../../db/schema/postContent';
import { posts } from '../../db/schema/posts';
import {
  clearAdminScriptCursor,
  readAdminScriptCursor,
  recordAdminScriptCursor,
} from '../../scripts/lib/adminScriptCursor';
import { type BackfillThrottle, fixedPauseThrottle } from '../../scripts/lib/backfillThrottle';
import { logger } from '../../utils/logger';
import { lookupOxyUsers } from '../../utils/oxyUserLookup';
import { deleteFederatedPostSubtree } from '../../services/federation/FederatedPostDeletionService';
import {
  createRemoteAccountClassifier,
  type RemoteAccountClassifier,
} from '../../services/federation/remoteAccountClassifier';

export const GONE_ACTOR_PURGE_SCRIPT = 'purgeGoneActorContent';
const CURSOR_SCOPE = 'actors';

export const DEFAULT_MIN_TOMBSTONE_AGE_DAYS = 7;
/** Actors examined in one run unless the operator asks for more. */
export const DEFAULT_ACTOR_LIMIT = 100;
/** Posts one live run may delete unless the operator asks for more. */
export const DEFAULT_POST_LIMIT = 5_000;
/** Posts per batch: each is its own deletion transaction. */
export const DEFAULT_BATCH_SIZE = 25;
/** Posts a dry run reads per actor; an actor with more is reported as truncated. */
export const DEFAULT_PREVIEW_POSTS_PER_ACTOR = 1_000;
const ACTOR_PAGE_SIZE = 50;
const ORIGIN_TIMEOUT_MS = 10_000;
const DAY_MS = 24 * 60 * 60 * 1000;

/** What an actor's origin says about it now. Only `gone` lets anything be removed. */
export interface OriginAnswer {
  verdict: 'gone' | 'alive' | 'unconfirmed';
  /** The status or reason behind the verdict. */
  detail: string;
}

/**
 * Ask `actorUri`'s origin whether the account is permanently gone: `410`, or a
 * `Tombstone` with that id. Redirects are not followed — another URL's answer is
 * not this actor's. `signedFetch` bounds the body (`ACTIVITYPUB_JSON_MAX_BYTES`,
 * an error status included) and the signal bounds the whole read; either limit
 * confirms nothing.
 */
export async function confirmActorGone(actorUri: string): Promise<OriginAnswer> {
  const unconfirmed = (detail: string): OriginAnswer => ({ verdict: 'unconfirmed', detail });
  if (!URL.canParse(actorUri) || isOwnActorUri(actorUri)) return unconfirmed('not-remote');
  // A blocked instance's content is `purgeBlockedDomainContent`'s to remove.
  if (isBlockedDomain(new URL(actorUri).hostname)) return unconfirmed('blocked-domain');
  const guard = await assertSafePublicUrl(actorUri);
  if (!guard.ok) return unconfirmed('unsafe-url');
  try {
    const response = await signedFetch(actorUri, AP_CONTENT_TYPE, {
      redirect: 'manual',
      signal: AbortSignal.timeout(ORIGIN_TIMEOUT_MS),
    });
    if (response.status === 410) {
      await response.body?.cancel().catch(() => undefined);
      return { verdict: 'gone', detail: '410' };
    }
    if (!response.ok) {
      await response.body?.cancel().catch(() => undefined);
      return unconfirmed(`http-${response.status}`);
    }
    const document = asRecord(await response.json());
    if (!document || document.id !== actorUri) return unconfirmed('unreadable');
    return primaryApType(document.type) === 'Tombstone'
      ? { verdict: 'gone', detail: 'tombstone' }
      : { verdict: 'alive', detail: String(response.status) };
  } catch {
    return unconfirmed('unreachable');
  }
}

/** What Oxy's user read says about the account behind a gone actor. */
export type GoneAccountAnswer = 'remote' | 'local' | 'unlisted' | 'unknown';

export async function lookupGoneAccount(oxyUserId: string): Promise<GoneAccountAnswer> {
  const answer = await lookupOxyUsers([oxyUserId], 'federation.gone_actor_purge').catch(() => null);
  if (!answer || answer.failed.length > 0) return 'unknown';
  const user = answer.found.find((candidate) => String(candidate.id) === oxyUserId);
  if (!user) return 'unlisted';
  return user.type === 'federated' || user.isFederated === true ? 'remote' : 'local';
}

/**
 * Whether an account Oxy lists nobody for is a remote one: `POST
 * /federation/actor-gone` — what the tombstone already sent — is accepted only
 * for a `type: federated` account with a single source. Anything else, including
 * a failure, is no.
 */
export async function confirmArchivedRemoteAccount(oxyUserId: string): Promise<boolean> {
  const outcome = await reportFederatedActorGone(oxyUserId);
  return outcome === 'archived' || outcome === 'already';
}

export interface GoneActorPurgeReport {
  dryRun: boolean;
  actorsScanned: number;
  actorsConfirmedGone: number;
  /**
   * Dry run only: confirmed-gone actors whose account Oxy lists nobody for. They
   * are counted as remote here; a live run asks Oxy and may keep them.
   */
  actorsAccountPending: number;
  /** Actors left alone, by why. */
  actorsKept: Record<string, number>;
  posts: {
    /** Posts of confirmed-gone actors examined. */
    matched: number;
    /** Would be deleted (dry run). */
    deletable: number;
    deleted: number;
    keptLocalAuthor: number;
    keptOtherTransport: number;
    /** More boosts and remote replies than one deletion may take. */
    tooLarge: number;
    /** Already gone by the time its turn came (a parent took it). */
    alreadyGone: number;
  };
  /** Others' direct replies to the posts that go: they stay, with no parent. */
  repliesKept: number;
  /** Actors a dry run saw only the first posts of. */
  truncatedActors: number;
  /** The stored cursor this run started after; null from the beginning. */
  resumedFrom: string | null;
  /** The last actor id fully processed. */
  cursor: string | null;
  passCompleted: boolean;
  postLimitReached: boolean;
  cursorWriteFailed: number;
}

export interface GoneActorPurgeOptions {
  /**
   * Defaults to `true`: reads and asks the origins, writes nothing. It starts
   * where the next live run would (the stored cursor), but is not bounded by
   * `postLimit`, so its counts may span several live runs.
   */
  dryRun?: boolean;
  /** Narrow the walk to these actors: a canary, and the suite. */
  actorUris?: readonly string[];
  /** Neither read nor write the stored cursor (a targeted run). */
  ignoreCursor?: boolean;
  /** Start from the beginning; a live run also forgets the stored cursor. */
  resetCursor?: boolean;
  actorLimit?: number;
  postLimit?: number;
  batchSize?: number;
  previewPostsPerActor?: number;
  minTombstoneAgeDays?: number;
  throttle?: BackfillThrottle;
  classifyRemote?: RemoteAccountClassifier;
  confirmGone?: (actorUri: string) => Promise<OriginAnswer>;
  lookupAccount?: (oxyUserId: string) => Promise<GoneAccountAnswer>;
  confirmArchivedAccount?: (oxyUserId: string) => Promise<boolean>;
  now?: Date;
}

interface GoneActor {
  id: string;
  uri: string;
  oxyUserId: string | null;
}

interface ActorPost {
  id: string;
  oxyUserId: string | null;
  actorUri: string | null;
}

const POST_COLUMNS = {
  id: posts.id,
  oxyUserId: posts.oxyUserId,
  actorUri: posts.federationActorUri,
} as const;

/**
 * Up to `limit` of an actor's stored posts, in no particular order: those stamped
 * with its URI, then the legacy ones its account owns under its own path. Each
 * read is driven by an index; an `ORDER BY` here would invite a walk of the
 * primary key.
 */
export function actorPostQueries(actor: GoneActor, limit: number) {
  const stamped = getDb()
    .select(POST_COLUMNS)
    .from(posts)
    .where(eq(posts.federationActorUri, actor.uri))
    .limit(limit);
  const underActor = actorlessPostOfActorSql(actor.uri);
  const legacy =
    actor.oxyUserId && underActor
      ? getDb()
          .select(POST_COLUMNS)
          .from(posts)
          .where(and(eq(posts.oxyUserId, actor.oxyUserId), underActor))
          .limit(limit)
      : null;
  return { stamped, legacy };
}

async function actorPosts(actor: GoneActor, limit: number): Promise<ActorPost[]> {
  const { stamped, legacy } = actorPostQueries(actor, limit);
  const rows: ActorPost[] = await stamped;
  if (rows.length >= limit || !legacy) return rows;
  return [...rows, ...(await legacy)].slice(0, limit);
}

/** Sort a batch into what may go and what stays, and count the replies it leaves behind. */
async function judgeBatch(
  actor: GoneActor,
  batch: readonly ActorPost[],
  classifyRemote: RemoteAccountClassifier,
  report: GoneActorPurgeReport,
): Promise<ActorPost[]> {
  const ids = batch.map((post) => post.id);
  const db = getDb();
  const [authors, otherCopies] = await Promise.all([
    db
      .select({ postId: postAuthorships.postId, oxyUserId: postAuthorships.oxyUserId })
      .from(postAuthorships)
      .where(inArray(postAuthorships.postId, ids)),
    db
      .select({ postId: postTransportCopies.postId })
      .from(postTransportCopies)
      .where(
        and(inArray(postTransportCopies.postId, ids), ne(postTransportCopies.actorUri, actor.uri)),
      ),
  ]);
  const everyAuthor = [...batch, ...authors].flatMap((row) =>
    row.oxyUserId ? [row.oxyUserId] : [],
  );
  const remote = await classifyRemote([...new Set(everyAuthor)]);

  const delivered = new Set(otherCopies.map((row) => row.postId));
  const locallyAuthored = new Set(
    [...authors, ...batch.map((post) => ({ postId: post.id, oxyUserId: post.oxyUserId }))].flatMap(
      (row) => (row.oxyUserId && !remote.has(row.oxyUserId) ? [row.postId] : []),
    ),
  );
  const doomed = batch.filter((post) => {
    if (locallyAuthored.has(post.id)) {
      report.posts.keptLocalAuthor += 1;
      return false;
    }
    if (delivered.has(post.id)) {
      report.posts.keptOtherTransport += 1;
      return false;
    }
    return true;
  });
  if (doomed.length > 0) {
    const [replies] = await db
      .select({ others: count() })
      .from(posts)
      .where(
        and(
          inArray(
            posts.parentPostId,
            doomed.map((post) => post.id),
          ),
          sql`${posts.federationActorUri} is distinct from ${actor.uri}`,
        ),
      );
    report.repliesKept += replies.others;
  }
  return doomed;
}

/** The tombstoned actors after `after`, oldest id first. */
async function goneActorPage(
  after: string | null,
  cutoff: Date,
  actorUris: readonly string[] | undefined,
  limit: number,
): Promise<GoneActor[]> {
  return getDb()
    .select({
      id: federatedActors.id,
      uri: federatedActors.uri,
      oxyUserId: federatedActors.oxyUserId,
    })
    .from(federatedActors)
    .where(
      and(
        eq(federatedActors.suspended, true),
        eq(federatedActors.protocol, 'activitypub'),
        lte(federatedActors.updatedAt, cutoff),
        after === null ? undefined : gt(federatedActors.id, after),
        actorUris ? inArray(federatedActors.uri, [...actorUris]) : undefined,
      ),
    )
    .orderBy(asc(federatedActors.id))
    .limit(limit);
}

/** The row still says tombstoned, unmoved and untouched: nothing refreshed it meanwhile. */
async function stillTombstoned(actorId: string, cutoff: Date): Promise<boolean> {
  const [row] = await getDb()
    .select({ id: federatedActors.id })
    .from(federatedActors)
    .where(
      and(
        eq(federatedActors.id, actorId),
        eq(federatedActors.suspended, true),
        lte(federatedActors.updatedAt, cutoff),
        isNull(federatedActors.movedTo),
      ),
    )
    .limit(1);
  return row !== undefined;
}

/** The caller owns the connection lifecycle, so a test can run this in-process. */
export async function purgeGoneActorContent(
  options: GoneActorPurgeOptions = {},
): Promise<GoneActorPurgeReport> {
  const dryRun = options.dryRun ?? true;
  const minAge = options.minTombstoneAgeDays ?? DEFAULT_MIN_TOMBSTONE_AGE_DAYS;
  if (!(minAge >= 1)) {
    throw new Error(`[${GONE_ACTOR_PURGE_SCRIPT}] refusing a tombstone age under 1 day`);
  }
  const cutoff = new Date((options.now ?? new Date()).getTime() - minAge * DAY_MS);
  const actorLimit = options.actorLimit ?? DEFAULT_ACTOR_LIMIT;
  const postLimit = options.postLimit ?? DEFAULT_POST_LIMIT;
  const batchSize = options.batchSize ?? DEFAULT_BATCH_SIZE;
  const preview = options.previewPostsPerActor ?? DEFAULT_PREVIEW_POSTS_PER_ACTOR;
  const throttle = options.throttle ?? fixedPauseThrottle(0);
  const classifyRemote =
    options.classifyRemote ??
    createRemoteAccountClassifier(undefined, 'federation.gone_actor_purge');
  const confirmGone = options.confirmGone ?? confirmActorGone;
  const lookupAccount = options.lookupAccount ?? lookupGoneAccount;
  const confirmArchivedAccount = options.confirmArchivedAccount ?? confirmArchivedRemoteAccount;
  const readsCursor = !options.ignoreCursor;
  const writesCursor = readsCursor && !dryRun;

  if (options.resetCursor && writesCursor) {
    await clearAdminScriptCursor(GONE_ACTOR_PURGE_SCRIPT, CURSOR_SCOPE);
  }
  const stored =
    readsCursor && !options.resetCursor
      ? await readAdminScriptCursor(GONE_ACTOR_PURGE_SCRIPT, CURSOR_SCOPE)
      : null;
  // A finished pass starts a new one, which asks the unconfirmed origins again.
  const resumed = stored && !stored.completedAt ? stored : null;

  const report: GoneActorPurgeReport = {
    dryRun,
    actorsScanned: 0,
    actorsConfirmedGone: 0,
    actorsAccountPending: 0,
    actorsKept: {},
    posts: {
      matched: 0,
      deletable: 0,
      deleted: 0,
      keptLocalAuthor: 0,
      keptOtherTransport: 0,
      tooLarge: 0,
      alreadyGone: 0,
    },
    repliesKept: 0,
    truncatedActors: 0,
    resumedFrom: resumed?.cursor ?? null,
    cursor: resumed?.cursor ?? null,
    passCompleted: false,
    postLimitReached: false,
    cursorWriteFailed: 0,
  };
  const scannedBefore = resumed?.scanned ?? 0;

  const saveCursor = async (completed: boolean): Promise<void> => {
    if (!writesCursor || report.cursor === null) return;
    const recorded = await recordAdminScriptCursor(GONE_ACTOR_PURGE_SCRIPT, CURSOR_SCOPE, {
      cursor: report.cursor,
      scanned: scannedBefore + report.actorsScanned,
      completed,
    });
    if (!recorded) report.cursorWriteFailed += 1;
  };
  const keep = (reason: string): void => {
    report.actorsKept[reason] = (report.actorsKept[reason] ?? 0) + 1;
  };
  const pace = () =>
    throttle.beforeBatch({
      cursor: report.cursor,
      scope: CURSOR_SCOPE,
      scanned: scannedBefore + report.actorsScanned,
    });

  /**
   * The classifier for one gone actor's posts, with its own account proven
   * remote — or why the actor is left alone. Only that account is ever reported
   * to Oxy, and only after its origin confirmed it gone.
   */
  const classifierFor = async (
    actor: GoneActor,
  ): Promise<RemoteAccountClassifier | { keptBecause: string }> => {
    const own = actor.oxyUserId;
    if (!own) return classifyRemote;
    const listed = await lookupAccount(own);
    if (listed === 'local' || listed === 'unknown') return { keptBecause: `account-${listed}` };
    if (listed === 'unlisted') {
      if (dryRun) report.actorsAccountPending += 1;
      else if (!(await confirmArchivedAccount(own))) return { keptBecause: 'account-unconfirmed' };
    }
    return async (ids) => {
      const others = await classifyRemote(ids.filter((id) => id !== own));
      return new Set(ids.filter((id) => id === own || others.has(id)));
    };
  };

  /** Returns false when the post limit stopped it before the actor was finished. */
  const purgeActor = async (
    actor: GoneActor,
    classify: RemoteAccountClassifier,
  ): Promise<boolean> => {
    if (dryRun) {
      await pace();
      const rows = await actorPosts(actor, preview + 1);
      if (rows.length > preview) report.truncatedActors += 1;
      const seen = rows.slice(0, preview);
      for (let start = 0; start < seen.length; start += batchSize) {
        await pace();
        const batch = seen.slice(start, start + batchSize);
        report.posts.matched += batch.length;
        report.posts.deletable += (await judgeBatch(actor, batch, classify, report)).length;
      }
      return true;
    }
    // Posts this run decided to leave, so a re-read does not return them forever.
    const left = new Set<string>();
    for (;;) {
      if (report.posts.deleted >= postLimit) return false;
      await pace();
      const rows = await actorPosts(actor, batchSize + left.size);
      const batch = rows
        .filter((row) => !left.has(row.id))
        .slice(0, Math.min(batchSize, postLimit - report.posts.deleted));
      if (batch.length === 0) return true;
      // Asked before every batch: a refresh that revived the actor stops its purge.
      if (!(await stillTombstoned(actor.id, cutoff))) {
        keep('revived');
        return true;
      }
      report.posts.matched += batch.length;
      const doomed = await judgeBatch(actor, batch, classify, report);
      const spared = new Set(batch.map((post) => post.id));
      for (const post of doomed) spared.delete(post.id);
      for (const id of spared) left.add(id);
      for (const post of doomed) {
        // No reply is swept along: every post the purge removes is judged on its own.
        const outcome = await deleteFederatedPostSubtree(post.id, post.actorUri, {
          keepReplies: true,
        });
        if (outcome === 'deleted') {
          report.posts.deleted += 1;
          continue;
        }
        if (outcome === 'too-large') report.posts.tooLarge += 1;
        else report.posts.alreadyGone += 1;
        left.add(post.id);
      }
    }
  };

  while (report.actorsScanned < actorLimit) {
    await pace();
    const page = await goneActorPage(
      report.cursor,
      cutoff,
      options.actorUris,
      Math.min(ACTOR_PAGE_SIZE, actorLimit - report.actorsScanned),
    );
    if (page.length === 0) {
      report.passCompleted = true;
      await saveCursor(true);
      break;
    }
    for (const actor of page) {
      if (!(await stillTombstoned(actor.id, cutoff))) {
        keep('moved-or-revived');
      } else {
        const answer = await throttle.outsideBatch(() => confirmGone(actor.uri));
        if (answer.verdict !== 'gone') {
          keep(`origin-${answer.verdict}:${answer.detail}`);
        } else {
          report.actorsConfirmedGone += 1;
          const classify = await throttle.outsideBatch(() => classifierFor(actor));
          if (typeof classify !== 'function') {
            keep(classify.keptBecause);
          } else if (!(await purgeActor(actor, classify))) {
            // The cursor stays before this actor: the next run finishes it.
            report.postLimitReached = true;
            await saveCursor(false);
            return report;
          }
        }
      }
      report.actorsScanned += 1;
      report.cursor = actor.id;
      await saveCursor(false);
    }
    logger.info(`[${GONE_ACTOR_PURGE_SCRIPT}] progress`, {
      dryRun,
      actorsScanned: report.actorsScanned,
      confirmedGone: report.actorsConfirmedGone,
      deleted: report.posts.deleted,
    });
  }

  return report;
}
