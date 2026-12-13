/**
 * THE ADMISSION POLICY: what an import writes, by who asked for it. One policy
 * for every network, asked where a remote post becomes a post
 * (`connectors/activitypub/outbox.service.ts`, `connectors/atproto/post.mapper.ts`).
 *
 *  - **What a person asks for always passes**: a followed account, a profile a
 *    signed-in person opened, and the context of a conversation (a reply's
 *    ancestors, a quoted post, a reposted original).
 *  - **What syncs on its own is on probation**, for an account no local user
 *    follows (and so are a post's replies read from its origin): at most {@link PROBATION_POST_LIMIT} of its posts per read (a
 *    history walk is one read), each judged by the quality judge
 *    (`services/quality/judge.ts`), and a mention inside it creates no account.
 *
 * A post already stored is never judged: it is neither dropped nor counted. The
 * ActivityPub discovery backfill keeps its own screen
 * (`connectors/activitypub/importAdmission.ts`); here it is only counted, and
 * its mentions held.
 *
 * `FEDERATION_IMPORT_ADMISSION` is `off` (nothing is asked), `shadow` (default:
 * every decision is counted and nothing changes) or `enforce`.
 */

import { MtnConfig } from '@mention/shared-types';
import { countLetters, ownText } from '../../services/quality/postShape';
import { config } from '../../config';
import { distinctRemoteActorUris, type FollowStatus } from '../../db/federation/followRepository';
import type { FederationImportReason } from '../../db/schema/federationImports';
import {
  judgeImports,
  loadStoredAuthorHistories,
  type StoredHistories,
} from '../../services/quality/consume/importHistory';
import type { JunkReason, QualityPost } from '../../services/quality/judge';
import { describeQueryError } from '../../utils/describeQueryError';
import { logger } from '../../utils/logger';
import { metrics } from '../../utils/metrics';
import { isDid } from '../atproto/constants';
import { bridgyActorUriForDid, didFromBridgyActorUri } from './bridgyActor';

/** Posts taken from one account no local user follows, per automatic read. */
export const PROBATION_POST_LIMIT = 20;

/**
 * Why an import happens: the reason the import ledger records, or one it has no
 * value for (its CHECK constraint lists them), which only this policy reads.
 */
export type ImportOrigin =
  | FederationImportReason
  /** A custom feed's output (a Bluesky feed generator), read for its viewer. */
  | 'custom_feed'
  /** A profile opened by somebody who is not signed in. */
  | 'anonymous_profile'
  /**
   * The replies a post's own network lists under it, read when somebody opens
   * the post (`connectors/remoteRepliesImport.ts`). Strangers' replies are where
   * spam lives, so they are on probation whoever opened the post.
   */
  | 'thread_replies';

/** What syncs on its own. Every other origin is a request, or the context of one. */
const AUTOMATIC_ORIGINS: ReadonlySet<ImportOrigin> = new Set<ImportOrigin>([
  'discovery_backfill',
  'custom_feed',
  'anonymous_profile',
  'thread_replies',
]);

/**
 * Whether a stored account note may answer for an import (`QUALITY_SIGNALS`):
 * only for the discovery backfill, which nobody opened. A profile somebody
 * opened, signed in or not, and a custom feed read for its viewer are content
 * they chose to see, so a note never drops anything from them.
 */
export function consultsStoredNotes(origin: ImportOrigin): boolean {
  return origin === 'discovery_backfill';
}

/** The write path a decision was taken on. */
export type ImportRoad =
  | 'activitypub_inbox'
  | 'activitypub_outbox'
  | 'activitypub_dependency'
  | 'atproto';

/** Why a candidate post was admitted or dropped. */
export type AdmissionRule =
  /** Somebody asked for it. */
  | 'requested'
  /** Read by an automatic sync, from an account followed here (or not known not to be). */
  | 'followed'
  /** The context of a post: a reply ancestor, a quoted post, a reposted original. */
  | 'context'
  /** On probation, and the judge kept it. */
  | 'passed'
  /** On probation, and the judge could not read it: kept. */
  | 'unreadable'
  /** The ActivityPub discovery screen's answer. */
  | 'discovery_screen'
  /** Past the posts one account gets per automatic read. */
  | 'probation_cap'
  | 'repeated_body'
  /** The judge's first reason. */
  | JunkReason;

/** A write nobody asked for: the mentions inside it create no account. */
export interface UnrequestedImport {
  road: ImportRoad;
  origin: ImportOrigin;
}

const NOBODY: ReadonlySet<string> = new Set();

export function countImportAdmission(
  road: ImportRoad,
  origin: ImportOrigin,
  rule: AdmissionRule,
  decision: 'admit' | 'drop' = 'admit',
): void {
  const mode = config.federation.importAdmission;
  if (mode === 'off') return;
  metrics.incrementCounter('federation_import_admission_total', 1, {
    mode,
    road,
    reason: origin,
    decision,
    rule,
  });
}

/** Every URI a follow of this account may be recorded under. */
function followSpellings(actorUri: string): string[] {
  if (isDid(actorUri)) return [actorUri, bridgyActorUriForDid(actorUri)];
  const did = didFromBridgyActorUri(actorUri);
  return did ? [actorUri, did] : [actorUri];
}

/**
 * The accounts among `actorUris` no local user follows (an outbound follow in one
 * of `statuses`, accepted unless the caller says otherwise, under either spelling
 * of a bridged Bluesky account). Throws when the follows cannot be read.
 */
export async function findUnfollowedAuthors(
  actorUris: readonly string[],
  statuses: readonly FollowStatus[] = ['accepted'],
): Promise<ReadonlySet<string>> {
  const uris = [...new Set(actorUris)];
  if (uris.length === 0) return NOBODY;
  const followed = new Set(
    await distinctRemoteActorUris({
      remoteActorUris: uris.flatMap(followSpellings),
      direction: 'outbound',
      statuses,
    }),
  );
  return new Set(uris.filter((uri) => !followSpellings(uri).some((s) => followed.has(s))));
}

/**
 * The stored account notes an import under `origin` may consult: only where
 * {@link consultsStoredNotes}, and only for accounts nobody here follows or has
 * asked to follow (a community's page relays members who may be). None when the
 * follows cannot be read, and nothing is read with `QUALITY_SIGNALS` off.
 */
export async function loadImportHistories(
  origin: ImportOrigin,
  actorUris: Iterable<string>,
): Promise<StoredHistories> {
  const consulted = config.quality.signals !== 'off' && consultsStoredNotes(origin);
  let strangers = NOBODY;
  try {
    if (consulted) strangers = await findUnfollowedAuthors([...actorUris], ['pending', 'accepted']);
  } catch (error) {
    logger.warn('[Federation] stored notes skipped: follows unreadable', describeQueryError(error));
  }
  return loadStoredAuthorHistories(strangers);
}

/**
 * The accounts among `actorUris` whose posts nobody asked for under `origin`:
 * those no local user follows, when the origin is automatic. None for a
 * requested origin, with the policy `off`, or when the follows cannot be read
 * (unknown never drops anything).
 */
export async function findUnrequestedAuthors(
  origin: ImportOrigin,
  actorUris: readonly string[],
): Promise<ReadonlySet<string>> {
  if (config.federation.importAdmission === 'off' || !AUTOMATIC_ORIGINS.has(origin)) return NOBODY;
  try {
    return await findUnfollowedAuthors(actorUris);
  } catch (error) {
    logger.warn('[Federation] import admission could not read follows', { error });
    return NOBODY;
  }
}

/** Whether decisions change what is written, not only what is counted. */
export function isImportAdmissionEnforced(): boolean {
  return config.federation.importAdmission === 'enforce';
}

/** One post a read offers. */
export interface AdmissionCandidate {
  authorUri: string;
  /** Already held: it counts towards its author, and is never judged or dropped. */
  stored: boolean;
  isReply: boolean;
  /** The post as the judge reads it. May throw: an unread post is kept. */
  read: () => QualityPost;
}

function readCandidate(candidate: AdmissionCandidate): QualityPost | undefined {
  try {
    return candidate.read();
  } catch {
    return undefined;
  }
}

// Only compare complete standalone text. Keep links, mentions, numbers and case in
// the key so a new destination, recipient or score makes a different post.
function comparableBody(post: QualityPost | undefined): string | undefined {
  if (
    !post ||
    post.structured ||
    post.hasImage ||
    post.hasVideo ||
    post.title ||
    post.hasOtherContent !== false
  )
    return;
  const body = post.body.normalize('NFC').trim().replace(/\s+/gu, ' ');
  if (
    countLetters(ownText(body)) >=
    MtnConfig.feed.recommendationQuality.pageVariety.nearDuplicate.minExactLetters
  )
    return body;
}

/**
 * Decide over the posts of one read, in the order read, count every new one, and
 * return those to write: all of them unless the policy is `enforce`.
 *
 * `alreadyRead` is how many posts of these authors a history walk read before
 * this page: they count against the same probation.
 */
export function admitImports<T extends AdmissionCandidate>(
  candidates: readonly T[],
  context: {
    road: ImportRoad;
    origin: ImportOrigin;
    unrequested: ReadonlySet<string>;
    alreadyRead?: number;
    /** Notes held for these authors; read only where {@link consultsStoredNotes}. */
    storedHistories?: StoredHistories;
  },
): readonly T[] {
  const mode = config.federation.importAdmission;
  if (mode === 'off') return candidates;
  const { road, origin, unrequested, alreadyRead = 0, storedHistories } = context;

  const judged = candidates.filter((candidate) => unrequested.has(candidate.authorUri));
  const inputs = judged.map((candidate) => ({
    authorKey: candidate.authorUri,
    isReply: candidate.isReply,
    post: readCandidate(candidate),
  }));
  const verdicts = judgeImports(
    inputs,
    consultsStoredNotes(origin) ? storedHistories : undefined,
    (index) => !judged[index].stored,
  );
  const seen = new Map<string, Set<string>>();
  const verdictOf = new Map(
    judged.map((candidate, index) => {
      const body =
        origin === 'discovery_backfill' && !candidate.isReply
          ? comparableBody(inputs[index].post)
          : undefined;
      // The local copy wins even when it came later in this batch.
      if (body && candidate.stored) remember(candidate.authorUri, body);
      return [candidate, { verdict: verdicts[index], body }] as const;
    }),
  );
  function remember(author: string, body: string) {
    const bodies = seen.get(author) ?? new Set<string>();
    bodies.add(body);
    seen.set(author, bodies);
  }
  const readOf = new Map<string, number>();

  const admitted = candidates.filter((candidate) => {
    const probation = unrequested.has(candidate.authorUri);
    const position = readOf.get(candidate.authorUri) ?? alreadyRead;
    readOf.set(candidate.authorUri, position + 1);
    if (candidate.stored) return true;

    let rule: AdmissionRule;
    let drop = false;
    if (!probation) {
      rule = AUTOMATIC_ORIGINS.has(origin) ? 'followed' : 'requested';
    } else if (position >= PROBATION_POST_LIMIT) {
      rule = 'probation_cap';
      drop = true;
    } else {
      const { verdict, body } = verdictOf.get(candidate) ?? {};
      rule = verdict ? (verdict.reasons[0] ?? 'passed') : 'unreadable';
      drop = verdict?.verdict === 'junk';
      if (!drop && body) {
        if (seen.get(candidate.authorUri)?.has(body)) {
          rule = 'repeated_body';
          drop = true;
        } else remember(candidate.authorUri, body);
      }
    }
    countImportAdmission(road, origin, rule, drop ? 'drop' : 'admit');
    return !drop;
  });
  return mode === 'enforce' ? admitted : candidates;
}

/**
 * The account behind a remote mention. In a post somebody asked for, `resolve`
 * finds it or creates it. In one nobody asked for, `enforce` only finds one
 * already held, so the mention otherwise stays a link; `shadow` resolves as
 * always and counts the accounts it would not have created.
 */
export async function resolveMentionAccount(
  unrequested: UnrequestedImport | undefined,
  find: () => Promise<string | null | undefined>,
  resolve: () => Promise<string | null | undefined>,
): Promise<string | null> {
  const mode = config.federation.importAdmission;
  if (!unrequested || mode === 'off') return (await resolve()) ?? null;
  let known: string | null | undefined;
  try {
    known = await find();
  } catch (error) {
    if (mode === 'enforce') throw error;
    return (await resolve()) ?? null;
  }
  if (!known) {
    metrics.incrementCounter('federation_import_mention_held_total', 1, {
      mode,
      road: unrequested.road,
      reason: unrequested.origin,
    });
  }
  if (mode === 'enforce') return known ?? null;
  return (await resolve()) ?? null;
}
