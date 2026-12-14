/**
 * What Bluesky does to Mention's own accounts (docs/bluesky-native.md#inbound),
 * read off the same Jetstream the other handlers read: replies to, quotes of and
 * mentions of our accounts, likes and reposts of our records, and follows of our
 * DIDs. The collection handlers (`postHandler.ts`, `engagementHandlers.ts`) find
 * these commits in memory against {@link OwnBlueskyAccounts}; this module is
 * what they do with them.
 *
 * Interacting with our content is what lets a stranger's account be created
 * here, the rule an inbound ActivityPub activity follows: the author, liker,
 * reposter or follower is resolved through Oxy (`fetchAndUpsertAtprotoProfile`)
 * unless Mention suspended it or its handle is on a blocked domain. Their posts
 * also meet Bluesky's moderation labels (`../postPolicy.ts`).
 *
 * Consent: an account is `active` only while its user shares to the fediverse
 * and Bluesky (the toggle off deletes it), so the set of our DIDs is the consent
 * check; nothing reaches a user whose account is gone.
 *
 * The notifications are the ActivityPub ones (`../../shared/inboundNotifications`),
 * sent only for what this call newly stored, so a redelivered commit notifies
 * nobody twice.
 */

import { inArray } from 'drizzle-orm';
import { isBannedFromCommunity } from '../../../db/communities/communityBanRepository';
import { findActorByUri } from '../../../db/federation/actorRepository';
import {
  deleteFollowById,
  findInboundAtprotoFollowsByRecord,
  upsertInboundAtprotoFollow,
} from '../../../db/federation/followRepository';
import { getDb } from '../../../db/postgres';
import { posts } from '../../../db/schema/posts';
import { logger } from '../../../utils/logger';
import { bridgeFollowEdge } from '../../activitypub/followBridge';
import { isRefusedOriginPerson } from '../../originEngagement/personPolicy';
import {
  notifyLocalMentionedUsers,
  notifyLocalPostOwnerOfEngagement,
  notifyLocalUserOfFollow,
} from '../../shared/inboundNotifications';
import { isOwnRecordUri } from '../ownAccounts';
import { type AtprotoPostRecord, extractMentionDids, recordQuotedUri } from '../post.mapper';
import { fetchAndUpsertAtprotoProfile } from '../profile.mapper';
import type { JetstreamCommit } from './protocol';

/** The post record as Jetstream decoded it. */
function postRecord(commit: JetstreamCommit): AtprotoPostRecord | undefined {
  const record = commit.record;
  return record && typeof record === 'object' ? (record as AtprotoPostRecord) : undefined;
}

/**
 * Whether a post record concerns one of our accounts: it replies into a thread
 * of ours (parent or root is our record), quotes our record, or mentions one of
 * our DIDs (`app.bsky.richtext.facet#mention`). Pure, in memory.
 */
export function addressesOwnAccounts(record: unknown, own: ReadonlyMap<string, string>): boolean {
  if (own.size === 0 || !record || typeof record !== 'object') return false;
  const post = record as AtprotoPostRecord;
  const refs = [post.reply?.parent?.uri, post.reply?.root?.uri, recordQuotedUri(post)];
  if (refs.some((uri) => typeof uri === 'string' && isOwnRecordUri(uri, own))) return true;
  return extractMentionDids(post).some((did) => own.has(did));
}

/**
 * The Oxy user of the Bluesky account `did`, for an interaction with our content:
 * the stored actor's, or one Oxy resolves now (minting it when new). `null` when
 * Mention refuses the account (suspended here, or a handle on a blocked domain);
 * `undefined` when it cannot be resolved now (Oxy down, or no such account).
 */
export async function resolveBlueskyActor(did: string): Promise<string | null | undefined> {
  const stored = await findActorByUri(did);
  if (stored?.suspended) return null;
  if (stored?.oxyUserId) return stored.oxyUserId;
  const actor = await fetchAndUpsertAtprotoProfile(did);
  if (!actor?.oxyUserId) return undefined;
  const person = { key: did, resolve: did, handle: actor.federatedUsername.toLowerCase() };
  return isRefusedOriginPerson(person) ? null : actor.oxyUserId;
}

/**
 * Resolve the accounts that interacted with our content and are not known here
 * yet, once each. Each one resolved is told to `remember`, so its later unlike,
 * unrepost or unfollow is matched in memory before the known set is re-read.
 *
 * @returns `did → oxyUserId` for those resolved, and `null` for those refused.
 */
export async function resolveBlueskyActors(
  dids: Iterable<string>,
  remember?: (did: string, oxyUserId: string) => void,
): Promise<Map<string, string | null>> {
  const resolved = new Map<string, string | null>();
  for (const did of new Set(dids)) {
    const oxyUserId = await resolveBlueskyActor(did);
    if (oxyUserId === undefined) continue;
    resolved.set(did, oxyUserId);
    if (oxyUserId) remember?.(did, oxyUserId);
  }
  return resolved;
}

/**
 * Notify our users about the posts these commits just created (each was newly
 * stored by this call): the parent's owner of a reply, the quoted post's owner of
 * a quote, and every mentioned account of ours of a mention — the notifications
 * an ActivityPub reply, quote or mention sends. Never throws.
 */
export async function notifyOwnAccountsOfPosts(
  created: readonly JetstreamCommit[],
  own: ReadonlyMap<string, string>,
): Promise<void> {
  if (created.length === 0) return;
  const byUri = new Map(created.map((commit) => [commit.uri, commit]));
  let rows: Array<{
    id: string;
    uri: string | null;
    oxyUserId: string | null;
    parentPostId: string | null;
    quoteOf: string | null;
  }>;
  try {
    rows = await getDb()
      .select({
        id: posts.id,
        uri: posts.federationActivityId,
        oxyUserId: posts.oxyUserId,
        parentPostId: posts.parentPostId,
        quoteOf: posts.quoteOf,
      })
      .from(posts)
      .where(inArray(posts.federationActivityId, [...byUri.keys()]));
  } catch (error) {
    logger.warn('[jetstream] could not read the posts to notify about', { error: String(error) });
    return;
  }
  for (const row of rows) {
    const commit = row.uri ? byUri.get(row.uri) : undefined;
    const author = row.oxyUserId;
    if (!commit || !author) continue;
    const entityType = row.parentPostId ? 'reply' : 'post';
    const repliedToIds = row.parentPostId
      ? await notifyLocalPostOwnerOfEngagement(row.parentPostId, author, 'reply', row.id, 'reply')
      : [];
    if (row.quoteOf) {
      await notifyLocalPostOwnerOfEngagement(row.quoteOf, author, 'quote', row.quoteOf, 'post');
    }
    const mentioned = [...new Set(extractMentionDids(postRecord(commit)))];
    const local = mentioned.flatMap((did) => own.get(did) ?? []);
    if (local.length > 0) {
      await notifyLocalMentionedUsers(
        local,
        mentioned.length,
        author,
        row.id,
        entityType,
        repliedToIds,
      );
    }
  }
}

/** A follow of one of our DIDs, by an account resolved to its Oxy user. */
export interface OwnAccountFollow {
  commit: JetstreamCommit;
  /** The local user the followed DID belongs to. */
  localUserId: string;
  followerOxyUserId: string;
}

/**
 * Store each follow of our accounts as an ActivityPub `Follow` is: the Oxy edge
 * first (it throws on failure, so the commit is tried again), then the inbound
 * row (`federated_follows`, network `atproto`, the follow record's AT-URI), then
 * the follow notification when the row is new. A self-follow and a follower a
 * community here banned write nothing.
 */
export async function followOwnAccounts(follows: readonly OwnAccountFollow[]): Promise<void> {
  for (const { commit, localUserId, followerOxyUserId } of follows) {
    if (followerOxyUserId === localUserId) continue;
    if (await isBannedFromCommunity(localUserId, followerOxyUserId)) continue;
    await bridgeFollowEdge(followerOxyUserId, localUserId, 'follow');
    if (await upsertInboundAtprotoFollow(localUserId, commit.did, commit.uri)) {
      await notifyLocalUserOfFollow(localUserId, followerOxyUserId);
    }
  }
}

/**
 * Undo the follows of our accounts these follow-record deletes name, as an
 * `Undo(Follow)` does: the Oxy edge first, then the row, so a failed bridge is
 * tried again with the row still there. A delete that names no stored follow
 * (someone else's, or one already undone) costs one indexed read.
 */
export async function unfollowOwnAccounts(
  deletes: ReadonlyArray<{ commit: JetstreamCommit; followerOxyUserId: string }>,
): Promise<void> {
  for (const { commit, followerOxyUserId } of deletes) {
    for (const follow of await findInboundAtprotoFollowsByRecord(commit.did, commit.uri)) {
      await bridgeFollowEdge(followerOxyUserId, follow.localUserId, 'unfollow');
      await deleteFollowById(follow.id);
    }
  }
}
