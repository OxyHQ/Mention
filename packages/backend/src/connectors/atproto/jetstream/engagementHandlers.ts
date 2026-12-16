/**
 * Likes, reposts and follows from Jetstream, kept current between accounts
 * Mention already holds — the live half of the remote graph mirror and the
 * Bluesky engagement import (`connectors/remoteGraphMirror.ts`,
 * `connectors/atproto/engagementImport.ts`), through their write paths.
 *
 * These collections are most of Bluesky's traffic (likes alone are several
 * hundred a second), and almost none of it concerns us. So every commit is
 * first matched IN MEMORY against the Bluesky accounts known here
 * ({@link createKnownBlueskyAccounts}); only a commit by a known account reaches
 * the database. Nothing is minted for a stranger, and nothing widens what the
 * mirror covers:
 *
 *  - **like**: a known account's like of a stored post is materialized with the
 *    like record's AT-URI as its id (`materializeEngagementRelationship`); its
 *    unlike tombstones that id.
 *  - **repost**: a known account's repost of a stored post becomes a boost under
 *    the repost's AT-URI (`importAtprotoRepost`, adopting a `getRepostedBy`
 *    sighting first); its unrepost deletes that boost
 *    (`deleteStoredAtprotoRecords`). With the poll backoff enforced, a FOLLOWED
 *    account's repost of a post not yet stored imports it first, as the periodic
 *    read would, since that read no longer comes every few minutes.
 *  - **follow**: an edge is added only when its source is an account whose
 *    following the mirror crawls and its target is an account known here, so
 *    the live edges are a subset of what a crawl could store and never expire
 *    unbounded; an unfollow deletes the edge by its record key.
 *
 * Our own accounts (`../ownAccounts.ts`) widen this by exactly one rule: a like
 * or repost of one of our records, or a follow of one of our DIDs, is applied
 * whoever made it, and its stranger is resolved (minted) for it, as an inbound
 * ActivityPub activity would be (`ownAccountInbound.ts`). It is stored under the
 * record's AT-URI like any other, our user is notified, and the account is
 * remembered as known so its unlike, unrepost or unfollow matches. A commit by
 * one of our DIDs is our own write echoing back and is skipped. With no account
 * of ours, none of this runs.
 */

import { config } from '../../../config';
import {
  findKnownBlueskyAccounts,
  requestAtprotoCatchUp,
} from '../../../db/federation/actorRepository';
import {
  deleteRemoteFollowEdgesByRecordKeys,
  findCrawledFollowingSources,
  upsertRemoteFollowEdges,
} from '../../../db/federation/remoteGraphRepository';
import {
  materializeEngagementRelationship,
  materializeEngagementTombstone,
} from '../../../services/engagement/PostEngagementCommandService';
import { bridgyActorUriForDid, didFromBridgyActorUri } from '../../shared/bridgyActor';
import { ActorResolutionPendingError } from '../../shared/ActorResolutionPendingError';
import { notifyLocalPostOwnerOfEngagement } from '../../shared/inboundNotifications';
import { logger } from '../../../utils/logger';
import { isDid } from '../constants';
import { adoptRepostSighting } from '../engagementImport';
import { isOwnRecordUri, type OwnBlueskyAccounts, ownBlueskyAccounts } from '../ownAccounts';
import { findStoredAtprotoPosts, importAtprotoRepost, importPostsByUri } from '../post.mapper';
import type { JetstreamCollectionHandler } from './JetstreamConsumer';
import { followOwnAccounts, resolveBlueskyActors, unfollowOwnAccounts } from './ownAccountInbound';
import { deleteStoredAtprotoRecords } from './postHandler';
import type { JetstreamCommit } from './protocol';
import { createFollowedBlueskyAccounts, type FollowedBlueskyAccounts } from './followedAccounts';
import { createRecentDeletions, type RecentDeletions } from './recentDeletions';

export const LIKE_COLLECTION = 'app.bsky.feed.like';
export const REPOST_COLLECTION = 'app.bsky.feed.repost';
export const FOLLOW_COLLECTION = 'app.bsky.graph.follow';

/** How long the known-account set is reused before it is read again. */
const KNOWN_ACCOUNTS_TTL_MS = 5 * 60_000;

/** `did → oxyUserId` for every Bluesky account known here. */
export interface KnownBlueskyAccounts {
  (): Promise<ReadonlyMap<string, string>>;
  /** Add an account resolved since the last read, until the next read lists it. */
  remember?(did: string, oxyUserId: string): void;
}

/**
 * The Bluesky accounts known here, by DID, re-read every few minutes. An account
 * stored through Bridgy Fed is keyed by the DID its actor URI carries, so one
 * person is one entry whichever way they reached us.
 */
export function createKnownBlueskyAccounts(
  load: () => Promise<Array<{ uri: string; oxyUserId: string }>> = () => findKnownBlueskyAccounts(),
): KnownBlueskyAccounts {
  let accounts = new Map<string, string>();
  let loadedAt = 0;
  const read = async () => {
    if (Date.now() - loadedAt >= KNOWN_ACCOUNTS_TTL_MS) {
      const byDid = new Map<string, string>();
      for (const row of await load()) {
        const did = isDid(row.uri) ? row.uri : didFromBridgyActorUri(row.uri);
        if (did && !byDid.has(did)) byDid.set(did, row.oxyUserId);
      }
      accounts = byDid;
      loadedAt = Date.now();
    }
    return accounts;
  };
  return Object.assign(read, {
    remember(did: string, oxyUserId: string) {
      if (!accounts.has(did)) accounts.set(did, oxyUserId);
    },
  });
}

/** The AT-URI a like or repost record points at (`subject` is a strong ref). */
function subjectUri(record: unknown): string | undefined {
  const subject = (record as { subject?: { uri?: unknown } } | undefined)?.subject;
  return typeof subject?.uri === 'string' ? subject.uri : undefined;
}

/** The DID a follow record points at (`subject` is the DID itself). */
function subjectDid(record: unknown): string | undefined {
  const subject = (record as { subject?: unknown } | undefined)?.subject;
  return typeof subject === 'string' && isDid(subject) ? subject : undefined;
}

/**
 * `AT-URI → local post id` for the stored posts among `uris`, by activity id or
 * upstream key, so a post Bridgy Fed delivered first is found under its AT-URI,
 * and for a record of our own accounts, the local post it was published from.
 */
async function storedPostIds(uris: readonly string[]): Promise<Map<string, string>> {
  const stored = await findStoredAtprotoPosts(uris, 'match');
  return new Map([...stored].map(([uri, post]) => [uri, post.id]));
}

/** Our own accounts, and the commits of a batch that are not ours (our own writes echoing back). */
async function notOurs(
  batch: readonly JetstreamCommit[],
  ownAccounts: OwnBlueskyAccounts,
): Promise<{ own: ReadonlyMap<string, string>; commits: readonly JetstreamCommit[] }> {
  const own = await ownAccounts();
  return { own, commits: own.size > 0 ? batch.filter((commit) => !own.has(commit.did)) : batch };
}

/**
 * The commits by known accounts, with each one's Oxy user — and, when we have
 * accounts, the creates of strangers that `touchOwn` our accounts, their author
 * resolved now (and remembered as known). `unresolved` lists the strangers who
 * could not be resolved yet; a refused one (suspended, a blocked domain) is
 * neither.
 */
async function byKnownAccounts(
  commits: readonly JetstreamCommit[],
  known: KnownBlueskyAccounts,
  touchOwn?: (commit: JetstreamCommit) => boolean,
): Promise<{ mine: Array<{ commit: JetstreamCommit; userId: string }>; unresolved: string[] }> {
  const accounts = await known();
  const strangers = touchOwn
    ? commits.filter(
        (commit) => commit.operation === 'create' && !accounts.has(commit.did) && touchOwn(commit),
      )
    : [];
  const resolved =
    strangers.length > 0
      ? await resolveBlueskyActors(
          strangers.map((commit) => commit.did),
          known.remember,
        )
      : new Map<string, string | null>();
  const mine = commits.flatMap((commit) => {
    const userId = accounts.get(commit.did) ?? resolved.get(commit.did);
    return userId ? [{ commit, userId }] : [];
  });
  const unresolved = [
    ...new Set(strangers.map((commit) => commit.did).filter((did) => !resolved.has(did))),
  ];
  return { mine, unresolved };
}

/** Whether a like or repost commit's subject is one of our records. */
function subjectIsOurs(own: ReadonlyMap<string, string>) {
  return (commit: JetstreamCommit): boolean =>
    own.size > 0 && isOwnRecordUri(subjectUri(commit.record) ?? '', own);
}

export interface LikeHandlerOptions {
  /** Our own accounts (the process's set by default). */
  own?: OwnBlueskyAccounts;
}

export function createLikeJetstreamHandler(
  known: KnownBlueskyAccounts,
  options: LikeHandlerOptions = {},
): JetstreamCollectionHandler {
  const ownAccounts = options.own ?? ownBlueskyAccounts;
  return {
    collection: LIKE_COLLECTION,
    async handle(batch) {
      const { own, commits } = await notOurs(batch, ownAccounts);
      const ours = subjectIsOurs(own);
      const { mine } = await byKnownAccounts(commits, known, own.size > 0 ? ours : undefined);
      if (mine.length === 0) return;
      const postIds = await storedPostIds(
        mine.flatMap(({ commit }) => {
          const uri = commit.operation === 'create' ? subjectUri(commit.record) : undefined;
          return uri ? [uri] : [];
        }),
      );
      for (const { commit, userId } of mine) {
        if (commit.operation === 'delete') {
          await materializeEngagementTombstone({
            kind: 'like',
            relationshipId: commit.uri,
            userId,
          });
          continue;
        }
        const postId =
          commit.operation === 'create' ? postIds.get(subjectUri(commit.record) ?? '') : undefined;
        if (postId) {
          const { changed } = await materializeEngagementRelationship({
            kind: 'like',
            relationshipId: commit.uri,
            userId,
            postId,
          });
          if (changed && ours(commit)) {
            await notifyLocalPostOwnerOfEngagement(postId, userId, 'like', postId, 'post');
          }
        }
      }
    },
  };
}

export interface RepostHandlerOptions {
  /** The followed accounts (the follow table by default). */
  followed?: FollowedBlueskyAccounts;
  /** The deletes the post handler noted: a deleted original is not read back. */
  deletions?: RecentDeletions;
  /** Our own accounts (the process's set by default). */
  own?: OwnBlueskyAccounts;
}

/**
 * Store the originals a followed account reposted that are not held yet. A post
 * the stream just deleted stays deleted, whatever the AppView still serves.
 * Never throws for an unreadable post: a repost that stays unresolved puts its
 * account back in the next periodic read instead of holding the stream.
 */
async function importRepostedOriginals(
  creates: ReadonlyArray<{ commit: JetstreamCommit }>,
  stored: ReadonlyMap<string, string>,
  followed: FollowedBlueskyAccounts,
  deletions: RecentDeletions,
): Promise<Map<string, string> | undefined> {
  const tracked = await followed();
  const wanted = creates.flatMap(({ commit }) => {
    const uri = subjectUri(commit.record);
    return uri && !stored.has(uri) && !deletions.has(uri) && tracked.has(commit.did)
      ? [{ did: commit.did, uri }]
      : [];
  });
  if (wanted.length === 0) return undefined;
  const uris = [...new Set(wanted.map(({ uri }) => uri))];
  try {
    await importPostsByUri(uris, {
      origin: 'repost_dependency',
      isDeleted: (uri) => deletions.has(uri),
    });
  } catch (error) {
    logger.warn('[jetstream] could not import reposted posts', { error: String(error) });
  }
  const imported = await storedPostIds(uris);
  const unresolved = wanted.filter(({ uri }) => !imported.has(uri)).map(({ did }) => did);
  if (unresolved.length > 0) await requestAtprotoCatchUp(unresolved);
  return imported;
}

export function createRepostJetstreamHandler(
  known: KnownBlueskyAccounts,
  options: RepostHandlerOptions = {},
): JetstreamCollectionHandler {
  const followed = options.followed ?? createFollowedBlueskyAccounts();
  const deletions = options.deletions ?? createRecentDeletions();
  const ownAccounts = options.own ?? ownBlueskyAccounts;
  return {
    collection: REPOST_COLLECTION,
    async handle(batch) {
      const { own, commits } = await notOurs(batch, ownAccounts);
      const ours = subjectIsOurs(own);
      const { mine } = await byKnownAccounts(commits, known, own.size > 0 ? ours : undefined);
      if (mine.length === 0) return;
      const creates = mine.filter(({ commit }) => commit.operation === 'create');
      const postIds = await storedPostIds(
        creates.flatMap(({ commit }) => subjectUri(commit.record) ?? []),
      );
      if (config.federation.followedPollBackoff === 'enforce') {
        const imported = await importRepostedOriginals(creates, postIds, followed, deletions);
        for (const [uri, postId] of imported ?? []) postIds.set(uri, postId);
      }
      for (const { commit, userId } of creates) {
        const postUri = subjectUri(commit.record);
        const originalPostId = postUri ? postIds.get(postUri) : undefined;
        if (!postUri || !originalPostId) continue;
        // A post of ours has no `getRepostedBy` sighting to adopt.
        const ofOurs = ours(commit);
        if (!ofOurs) await adoptRepostSighting(commit.did, postUri, commit.uri);
        const created = await importAtprotoRepost({
          activityId: commit.uri,
          originalPostId,
          boosterOxyUserId: userId,
          boosterDid: commit.did,
        });
        if (created && ofOurs) {
          await notifyLocalPostOwnerOfEngagement(
            originalPostId,
            userId,
            'boost',
            originalPostId,
            'post',
          );
        }
      }
      await deleteStoredAtprotoRecords(
        mine.filter(({ commit }) => commit.operation === 'delete').map(({ commit }) => commit),
      );
    },
  };
}

export interface FollowHandlerOptions {
  /** Our own accounts (the process's set by default). */
  own?: OwnBlueskyAccounts;
}

export function createFollowJetstreamHandler(
  known: KnownBlueskyAccounts,
  options: FollowHandlerOptions = {},
): JetstreamCollectionHandler {
  const ownAccounts = options.own ?? ownBlueskyAccounts;
  return {
    collection: FOLLOW_COLLECTION,
    async handle(batch) {
      const { own, commits } = await notOurs(batch, ownAccounts);
      const followsOurs = (commit: JetstreamCommit) => own.has(subjectDid(commit.record) ?? '');
      const { mine, unresolved } = await byKnownAccounts(
        commits,
        known,
        own.size > 0 ? followsOurs : undefined,
      );
      if (mine.length === 0 && unresolved.length === 0) return;
      const accounts = await known();

      if (own.size > 0) {
        await followOwnAccounts(
          mine.flatMap(({ commit, userId }) => {
            const localUserId =
              commit.operation === 'create' ? own.get(subjectDid(commit.record) ?? '') : undefined;
            return localUserId ? [{ commit, localUserId, followerOxyUserId: userId }] : [];
          }),
        );
        await unfollowOwnAccounts(
          mine
            .filter(({ commit }) => commit.operation === 'delete')
            .map(({ commit, userId }) => ({ commit, followerOxyUserId: userId })),
        );
      }

      const follows = mine.flatMap(({ commit }) => {
        const target = commit.operation === 'create' ? subjectDid(commit.record) : undefined;
        return target && accounts.has(target) ? [{ commit, target }] : [];
      });
      if (follows.length > 0) {
        // The crawl row is keyed by the actor's URI: the DID, or its Bridgy one.
        const crawled = await findCrawledFollowingSources(
          follows.flatMap(({ commit }) => [commit.did, bridgyActorUriForDid(commit.did)]),
        );
        const edges = follows
          .filter(
            ({ commit }) =>
              crawled.has(commit.did) || crawled.has(bridgyActorUriForDid(commit.did)),
          )
          .map(({ commit, target }) => ({
            sourceUri: commit.did,
            targetUri: target,
            recordKey: commit.rkey,
          }));
        await upsertRemoteFollowEdges(edges, new Date());
      }

      await deleteRemoteFollowEdgesByRecordKeys(
        mine
          .filter(({ commit }) => commit.operation === 'delete')
          .map(({ commit }) => ({ sourceUri: commit.did, recordKey: commit.rkey })),
      );
      // A follower of ours Oxy could not resolve yet: the consumer tries again.
      if (unresolved.length > 0) {
        throw new ActorResolutionPendingError(unresolved[0], 'Bluesky follow of our account');
      }
    },
  };
}
