/**
 * Looking at the post itself while its lists are being read, and taking back or
 * rewriting what its origin took back or rewrote (`FEDERATION_ORIGIN_CHANGES`,
 * only under `FEDERATION_ORIGIN_PEOPLE=enforce`). In the background: nobody
 * waits for it. At most once per post per `refreshIntervalMs`, on the `list`
 * budget of `limits.ts`, counted against the reader who opened the list.
 *
 * A removal is irreversible, so it takes the origin saying the post is gone AND
 * the author still answering, from the same server, with their own live actor
 * document (not suspended, not a `Tombstone`). A parked or broken domain answers
 * `410` or `404` for everything; it does not answer with the author.
 *
 * | Origin       | The post is gone                                                          |
 * | ------------ | ------------------------------------------------------------------------- |
 * | ActivityPub  | `410`, or a `Tombstone` with the object's id                              |
 * | Mastodon     | also: the object answers `404`, and so does the public REST API, as the application, to a request that names nobody |
 * | Bluesky      | never removed here, only counted (below)                                  |
 * | X            | never checked: FxTwitter answers `404` for live posts                     |
 *
 * Everything else (a refusal, a 5xx, a timeout, a redirect, an unreadable body,
 * an author who is gone too) changes nothing: a deleted ACCOUNT is its `Delete`'s
 * and `purgeGoneActorContent`'s to apply.
 *
 * **Bluesky.** The AppView omits hidden and taken-down posts, and the author's
 * PDS answers `RecordNotFound` for a record under a reversible takedown just as it
 * does for a deleted one. Telling them apart takes the repository's signed tree,
 * which Mention does not read, so a missing post is counted (`unproven`) and
 * kept. Deletions arrive through Jetstream.
 *
 * A removal goes through the path an inbound `Delete` takes
 * (`removeDeliveredPost`), so the replies people here wrote stay and a post a
 * person here owns is not removed. Only the post's author, on the server that
 * holds the post, speaks for it: a bridged copy is the bridge's to remove.
 *
 * An edit is applied (`applyObservedEdit`) when the object is publicly addressed,
 * carries the post it replaces, and its `updated` is later than the stored body,
 * which its primary rendition's id dates. A post a person here owns is not
 * rewritten. Bluesky has no edits.
 *
 * In `shadow` the post is read and what would be removed or rewritten is counted.
 */

import { and, eq } from 'drizzle-orm';
import { config } from '../../config';
import type { PostRecord } from '../../db/posts/postRecord';
import { getDb } from '../../db/postgres';
import { postContentVariants } from '../../db/schema/postContent';
import { logger } from '../../utils/logger';
import { metrics } from '../../utils/metrics';
import { idTimestampMs } from '../../utils/idTimestamp';
import { isApActorType } from '@oxy.so/federation';
import { isApPostObjectType, primaryApType } from '../activitypub/apSchemas';
import { asRecord, extractActorUri, sameOrigin } from '../activitypub/helpers';
import { inboxProcessingService } from '../activitypub/inbox.service';
import { getMastodonJson, mastodonApiSupport } from '../activitypub/mastodonPublicStatuses';
import { captureOriginTotals } from './capture';
import { activityPubCounts } from './counts';
import { failureResult, isAppViewHostFailure, settleOriginFailure } from './failure';
import { fetchActivityPubDocument, fetchBlueskyCounts } from './fetch';
import { claimOriginReads } from './limits';
import { mastodonStatusRef } from './peopleFetch';
import { refreshIntervalMs } from './record';
import type { OriginTarget } from './target';

/** An `updated` further in the future than this is not believed. */
const MAX_CLOCK_SKEW_MS = 5 * 60_000;

type CheckableTarget = Extract<OriginTarget, { source: 'activitypub' | 'atproto' }>;

interface Check {
  post: PostRecord;
  target: CheckableTarget;
  /** The post's own object id and author. */
  uri: string;
  actorUri: string;
  /** Who opened the list this check follows. */
  viewerId: string;
  claimedAt: number;
}

const running = new Set<Promise<void>>();

/** Test seam: resolves once no check is running. */
export async function originPostChecksIdle(): Promise<void> {
  await Promise.all([...running]);
}

function count(check: Check, change: 'check' | 'delete' | 'edit', result: string): void {
  metrics.incrementCounter('federation_origin_change_total', 1, {
    mode: config.federation.originChanges,
    source: check.target.source,
    change,
    result,
  });
}

const claimId = (kind: 'check' | 'confirm', postId: string) => `${kind}:${postId}`;

/** When the claim was taken, or `undefined` when this read is not due or not affordable. */
async function claim(
  check: Omit<Check, 'claimedAt'>,
  kind: 'check' | 'confirm',
): Promise<number | undefined> {
  const answer = await claimOriginReads({
    budget: 'list',
    person: check.viewerId,
    source: check.target.source,
    host: check.target.host,
    posts: [
      {
        postId: claimId(kind, check.post.id),
        intervalMs: refreshIntervalMs(check.post.createdAt.getTime()),
      },
    ],
  });
  return answer.status === 'ok' && answer.claimed.length > 0 ? answer.claimedAt : undefined;
}

/** The post's own id and author on its own network, or undefined when it has none. */
function originAuthor(
  post: PostRecord,
  target: CheckableTarget,
): { uri: string; actorUri: string } | undefined {
  const uri = post.federation?.activityId;
  const actorUri = post.federation?.actorUri;
  // A bridged copy names the bridge's object, which the origin here is not.
  if (!uri || !actorUri || uri !== target.uri) return undefined;
  const ownAuthor =
    target.source === 'atproto' ? uri.startsWith(`at://${actorUri}/`) : sameOrigin(actorUri, uri);
  return ownAuthor ? { uri, actorUri } : undefined;
}

async function remove(check: Check, evidence: string): Promise<void> {
  if (config.federation.originChanges !== 'enforce') {
    count(check, 'delete', 'would_delete');
    return;
  }
  const { outcome } = await inboxProcessingService.removeDeliveredPost(check.uri, check.actorUri);
  count(check, 'delete', outcome);
  logger.info('[OriginEngagement] applied an origin deletion', { evidence, outcome });
}

/** When the stored body was written: its primary rendition's id, minted then. */
async function contentWrittenAt(post: PostRecord): Promise<number | undefined> {
  const [primary] = await getDb()
    .select({ id: postContentVariants.id })
    .from(postContentVariants)
    .where(and(eq(postContentVariants.postId, post.id), eq(postContentVariants.position, 0)));
  if (primary) return idTimestampMs(primary.id);
  // No text to date it by: the post's own insert, and one edit at most.
  return post.isEdited ? undefined : idTimestampMs(post.id);
}

async function applyEdit(check: Check, object: Record<string, unknown>): Promise<void> {
  // Some software stamps `updated` on every object: one equal to `published`
  // says it was never edited.
  if (object.updated === object.published) return;
  const updated = typeof object.updated === 'string' ? Date.parse(object.updated) : NaN;
  if (!Number.isFinite(updated) || updated > Date.now() + MAX_CLOCK_SKEW_MS) return;
  const writtenAt = await contentWrittenAt(check.post);
  if (writtenAt === undefined || updated <= writtenAt) return;
  if (config.federation.originChanges !== 'enforce') {
    count(check, 'edit', 'would_edit');
    return;
  }
  count(check, 'edit', await inboxProcessingService.applyObservedEdit(object, check.actorUri));
}

/**
 * Whether the author still answers with their own live actor document: what every
 * removal needs beside the origin's word that the post is gone.
 */
async function authorIsLive(check: Check): Promise<boolean> {
  const author = await fetchActivityPubDocument(check.actorUri);
  return (
    author.kind === 'ok' &&
    isApActorType(author.document.type) &&
    author.document.suspended !== true
  );
}

/** Mastodon's own refusal (`{"error": "…"}`), not a proxy's page. */
function saysError(body: Buffer | undefined): boolean {
  if (!body) return false;
  try {
    return typeof asRecord(JSON.parse(body.toString('utf8')))?.error === 'string';
  } catch {
    return false;
  }
}

/**
 * Whether a Mastodon server's `404` for the object means the post is gone, and not
 * that this server may not see it: its public API, naming nobody, says so too.
 */
async function publicApiLacks(status: { origin: string; id: string }): Promise<boolean> {
  const listed = await getMastodonJson(`${status.origin}/api/v1/statuses/${status.id}`);
  return listed.kind === 'http' && listed.status === 404 && saysError(listed.body);
}

/** The object answered that it is gone (`410`, a `Tombstone`): the author confirms. */
async function removeIfAuthorLive(check: Check, evidence: string): Promise<void> {
  if ((await claim(check, 'confirm')) !== undefined && (await authorIsLive(check))) {
    return remove(check, evidence);
  }
  count(check, 'check', 'unconfirmed');
}

async function removeIfMastodonConfirms(check: Check): Promise<void> {
  const status = mastodonStatusRef(check.uri);
  if (
    status &&
    (await mastodonApiSupport(status.origin))?.statuses &&
    (await claim(check, 'confirm')) !== undefined &&
    (await publicApiLacks(status)) &&
    (await authorIsLive(check))
  ) {
    return remove(check, 'mastodon-404');
  }
  count(check, 'check', 'unconfirmed');
}

async function checkActivityPub(check: Check): Promise<void> {
  const answer = await fetchActivityPubDocument(check.uri);
  if (answer.kind !== 'ok') {
    if (answer.kind === 'status' && answer.status === 410) {
      return removeIfAuthorLive(check, '410');
    }
    if (answer.kind === 'status' && answer.status === 404) return removeIfMastodonConfirms(check);
    count(check, 'check', failureResult(answer));
    return settle(check, answer);
  }
  const object = answer.document;
  if (primaryApType(object.type) === 'Tombstone') return removeIfAuthorLive(check, 'tombstone');
  if (!isApPostObjectType(object.type) || extractActorUri(object.attributedTo) !== check.actorUri) {
    return count(check, 'check', 'unusable');
  }
  count(check, 'check', 'present');
  captureOriginTotals('activitypub', [
    { objectUri: check.uri, counts: activityPubCounts(object), post: 'stored' },
  ]);
  await applyEdit(check, object);
}

function settle(check: Check, failure: Parameters<typeof failureResult>[0]): Promise<void> {
  return settleOriginFailure({
    failure,
    host: check.target.host,
    claims: [claimId('check', check.post.id)],
    claimedAt: check.claimedAt,
    budget: 'list',
    person: check.viewerId,
    aboutHost: check.target.source === 'atproto' ? isAppViewHostFailure : undefined,
  });
}

/** Reads the totals, and counts a post the AppView omits: see the table above. */
async function checkBluesky(check: Check): Promise<void> {
  const answer = await fetchBlueskyCounts([check.uri], { attempts: 1 });
  if (answer.kind !== 'ok') {
    count(check, 'check', failureResult(answer));
    return settle(check, answer);
  }
  const counts = answer.counts.get(check.uri);
  if (!counts) return count(check, 'delete', 'unproven');
  count(check, 'check', 'present');
  captureOriginTotals('atproto', [{ objectUri: check.uri, counts, post: 'stored' }]);
}

async function run(post: PostRecord, target: CheckableTarget, viewerId: string): Promise<void> {
  const author = originAuthor(post, target);
  if (!author) return;
  const unclaimed = { post, target, viewerId, ...author };
  const claimedAt = await claim(unclaimed, 'check');
  if (claimedAt === undefined) return;
  const check = { ...unclaimed, claimedAt };
  await (target.source === 'atproto' ? checkBluesky(check) : checkActivityPub(check));
}

/**
 * Check `post` at its origin, in the background. Never throws and does no work
 * unless both switches ask for it.
 */
export function checkOriginPost(post: PostRecord, target: OriginTarget, viewerId: string): void {
  const { originPeople, originChanges } = config.federation;
  if (originPeople !== 'enforce' || originChanges === 'off' || target.source === 'x') return;
  const check = run(post, target, viewerId)
    .catch((error: unknown) => {
      logger.warn('[OriginEngagement] post check failed', {
        source: target.source,
        error: error instanceof Error ? error.message : String(error),
      });
    })
    .finally(() => running.delete(check));
  running.add(check);
}
