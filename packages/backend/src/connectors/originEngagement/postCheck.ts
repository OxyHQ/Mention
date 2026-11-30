/**
 * Looking at the post itself while its lists are being read, and taking back or
 * rewriting what its origin took back or rewrote (`FEDERATION_ORIGIN_CHANGES`,
 * only under `FEDERATION_ORIGIN_PEOPLE=enforce`). In the background: nobody
 * waits for it. At most once per post per `refreshIntervalMs`, on the `list`
 * budget of `limits.ts`.
 *
 * A removal is irreversible, so only an origin that SAYS the post is gone counts:
 *
 * | Origin       | Gone                                                                                   |
 * | ------------ | -------------------------------------------------------------------------------------- |
 * | ActivityPub  | `410`, or a `Tombstone` with the object's id                                             |
 * | Mastodon     | also: the object answers `404`, AND so does the public REST API, as the application, to a request that names nobody, AND the author still answers (or is `410`) and is not suspended |
 * | Bluesky      | the AppView omits the post AND the author's own repository answers `RecordNotFound`      |
 * | X            | never: FxTwitter answers `404` for live posts                                           |
 *
 * Everything else (a refusal, a 5xx, a timeout, a redirect, an unreadable body)
 * changes nothing. A removal and an edit go through the paths an inbound
 * `Delete` and `Update` take (`removeDeliveredPost`, `applyObservedEdit`,
 * `deleteStoredAtprotoRecords`), so the replies people here wrote stay and a post
 * a person here owns is not removed. Only the post's author, on the server that
 * holds the post, speaks for it: a bridged copy is the bridge's to remove.
 *
 * An edit is applied when the object's `updated` is later than the stored body,
 * which its primary rendition's id dates. Bluesky has no edits.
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
import { isApPostObjectType, primaryApType } from '../activitypub/apSchemas';
import { asRecord, extractActorUri, sameOrigin } from '../activitypub/helpers';
import { inboxProcessingService } from '../activitypub/inbox.service';
import { getMastodonJson, mastodonApiSupport } from '../activitypub/mastodonPublicStatuses';
import { POST_COLLECTION } from '../atproto/constants';
import { pdsEndpointFromDidDocument, resolveDidDocument } from '../atproto/identityResolver';
import { deleteStoredAtprotoRecords } from '../atproto/jetstream/postHandler';
import { XrpcError, xrpcGet } from '../atproto/xrpcClient';
import { captureOriginTotals } from './capture';
import { activityPubCounts } from './counts';
import { failureResult, settleOriginFailure } from './failure';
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
  const { uri, actorUri, target } = check;
  const outcome =
    target.source === 'atproto'
      ? (await deleteStoredAtprotoRecords([{ uri, did: actorUri }])) > 0
        ? 'deleted'
        : 'kept'
      : (await inboxProcessingService.removeDeliveredPost(uri, actorUri)).outcome;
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
 * Whether a Mastodon server's `404` for the object means the post is gone, and not
 * that this server may not see it: see the table above.
 */
async function mastodonConfirmsGone(check: Check): Promise<boolean> {
  const status = mastodonStatusRef(check.uri);
  if (!status || !(await mastodonApiSupport(status.origin))?.statuses) return false;
  if ((await claim(check, 'confirm')) === undefined) return false;

  const listed = await getMastodonJson(`${status.origin}/api/v1/statuses/${status.id}`);
  if (listed.kind !== 'http' || listed.status !== 404 || !saysError(listed.body)) return false;

  const author = await fetchActivityPubDocument(check.actorUri);
  if (author.kind === 'ok') return author.document.suspended !== true;
  return author.kind === 'status' && author.status === 410;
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

async function checkActivityPub(check: Check): Promise<void> {
  const answer = await fetchActivityPubDocument(check.uri);
  if (answer.kind !== 'ok') {
    if (answer.kind === 'status' && answer.status === 410) return remove(check, '410');
    if (answer.kind === 'status' && answer.status === 404) {
      if (await mastodonConfirmsGone(check)) return remove(check, 'mastodon-404');
      return count(check, 'check', 'unconfirmed');
    }
    count(check, 'check', failureResult(answer));
    return settle(check, answer);
  }
  const object = answer.document;
  if (primaryApType(object.type) === 'Tombstone') return remove(check, 'tombstone');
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
  });
}

async function checkBluesky(check: Check): Promise<void> {
  const answer = await fetchBlueskyCounts([check.uri], { attempts: 1 });
  if (answer.kind !== 'ok') {
    count(check, 'check', failureResult(answer));
    return settle(check, answer);
  }
  const counts = answer.counts.get(check.uri);
  if (counts) {
    count(check, 'check', 'present');
    captureOriginTotals('atproto', [{ objectUri: check.uri, counts, post: 'stored' }]);
    return;
  }
  // The AppView omits hidden and taken-down posts too. Only the author's own
  // repository can say the record no longer exists.
  if (await repositoryLacksRecord(check)) return remove(check, 'record-not-found');
  count(check, 'check', 'unconfirmed');
}

async function repositoryLacksRecord(check: Check): Promise<boolean> {
  const rkey = check.uri.slice(`at://${check.actorUri}/${POST_COLLECTION}/`.length);
  if (!rkey || rkey.includes('/')) return false;
  if ((await claim(check, 'confirm')) === undefined) return false;
  const document = await resolveDidDocument(check.actorUri);
  const endpoint = document && pdsEndpointFromDidDocument(document);
  if (!endpoint || !URL.canParse(endpoint)) return false;
  const pds = new URL(endpoint);
  if (pds.protocol !== 'https:') return false;
  try {
    await xrpcGet(
      pds.host,
      'com.atproto.repo.getRecord',
      { repo: check.actorUri, collection: POST_COLLECTION, rkey },
      { attempts: 1 },
    );
    return false;
  } catch (err) {
    return err instanceof XrpcError && err.code === 'RecordNotFound';
  }
}

async function run(post: PostRecord, target: CheckableTarget): Promise<void> {
  const author = originAuthor(post, target);
  if (!author) return;
  const unclaimed = { post, target, ...author };
  const claimedAt = await claim(unclaimed, 'check');
  if (claimedAt === undefined) return;
  const check = { ...unclaimed, claimedAt };
  await (target.source === 'atproto' ? checkBluesky(check) : checkActivityPub(check));
}

/**
 * Check `post` at its origin, in the background. Never throws and does no work
 * unless both switches ask for it.
 */
export function checkOriginPost(post: PostRecord, target: OriginTarget): void {
  const { originPeople, originChanges } = config.federation;
  if (originPeople !== 'enforce' || originChanges === 'off' || target.source === 'x') return;
  const check = run(post, target)
    .catch((error: unknown) => {
      logger.warn('[OriginEngagement] post check failed', {
        source: target.source,
        error: error instanceof Error ? error.message : String(error),
      });
    })
    .finally(() => running.delete(check));
  running.add(check);
}
