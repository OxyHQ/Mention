import type { PostContent } from '@mention/shared-types';
import type { LocalNetworkEvent } from '@oxy.so/federation';
import { findAccountByUser } from '../../../db/atproto/accountRepository';
import { initialRepositoryOps, loadHistoryPosts } from './history';
import { queueRepoWrites } from './repoQueue';
import type { RepoAccount, RepoOp } from './repoOps';
import { newRecordKey } from './tid';

/**
 * Local events into writes of the actor's own Bluesky repository
 * (docs/bluesky-native.md#outbound). Only an actor with an ACTIVE account gets
 * anything written; for everyone else this is a no-op, which is what keeps the
 * outbound path inert until an account exists
 * (docs/bluesky-native.md#enrollment-the-only-switch).
 *
 * The connector registry's gates (publication policy, closed audience,
 * `fediverseSharing`, no `direct` posts) have already run; the writes re-read
 * the post when they apply, so a post that stopped being public by then is
 * removed instead of published.
 */

/** The acting user of an event. */
function actorOf(event: LocalNetworkEvent<PostContent>): string {
  return event.kind === 'follow.add' || event.kind === 'follow.remove'
    ? event.localOxyUserId
    : event.actorOxyUserId;
}

function isoTime(value: string | Date | undefined, fallback: Date): string {
  const date = value instanceof Date ? value : value ? new Date(value) : fallback;
  return Number.isNaN(date.getTime()) ? fallback.toISOString() : date.toISOString();
}

/**
 * The writes an event asks for. `followDid` is the followed account's DID,
 * resolved by the caller (a follow event names what the person typed). Pure,
 * except for the record keys drawn for new likes, reposts and follows.
 */
export function opsForEvent(
  event: LocalNetworkEvent<PostContent>,
  options: { followDid?: string; now?: Date } = {},
): RepoOp[] {
  const now = options.now ?? new Date();
  switch (event.kind) {
    case 'post.create':
    case 'post.update': {
      const boostOf = event.post.boostOf ? String(event.post.boostOf) : null;
      if (boostOf) {
        return [
          {
            op: 'repost.put',
            postId: boostOf,
            rkey: newRecordKey(now.getTime()),
            createdAt: isoTime(event.post.createdAt, now),
          },
        ];
      }
      return [{ op: 'post.put', postId: String(event.post._id) }];
    }
    case 'post.delete':
      return [{ op: 'post.delete', postId: String(event.post._id) }];
    case 'post.boost':
      return [
        {
          op: 'repost.put',
          postId: event.boost.boostOf,
          rkey: newRecordKey(now.getTime()),
          createdAt: isoTime(event.boost.createdAt, now),
        },
      ];
    case 'post.unboost':
      return [{ op: 'repost.delete', postId: event.boost.boostOf }];
    case 'post.like':
      return [
        {
          op: 'like.put',
          postId: event.like.postId,
          rkey: newRecordKey(now.getTime()),
          createdAt: now.toISOString(),
        },
      ];
    case 'post.unlike':
      return [{ op: 'like.delete', postId: event.like.postId }];
    case 'actor.update':
      return [{ op: 'profile' }];
    case 'follow.add':
      return options.followDid
        ? [
            {
              op: 'follow.put',
              did: options.followDid,
              rkey: newRecordKey(now.getTime()),
              createdAt: now.toISOString(),
            },
          ]
        : [];
    case 'follow.remove':
      return options.followDid ? [{ op: 'follow.delete', did: options.followDid }] : [];
    default: {
      const exhaustive: never = event;
      throw new Error(`Unhandled local event ${JSON.stringify(exhaustive)}`);
    }
  }
}

/** The user's account when it is active: the repository writes go into. */
export async function activeRepository(oxyUserId: string): Promise<RepoAccount | null> {
  const account = await findAccountByUser(oxyUserId);
  if (account?.status !== 'active' || !account.did) return null;
  return { oxyUserId, did: account.did };
}

/**
 * Queue the writes an event asks for in the actor's repository. Nothing for an
 * actor without an active account. Throws when the writes cannot be queued.
 */
export async function writeEventToRepository(
  event: LocalNetworkEvent<PostContent>,
  options: { followDid?: string } = {},
): Promise<void> {
  const repository = await activeRepository(actorOf(event));
  if (!repository) return;
  await queueRepoWrites(repository, opsForEvent(event, options));
}

/**
 * Open a new repository: its profile, then its history oldest first
 * (docs/bluesky-native.md#history), queued before the account turns active so a
 * live write made meanwhile lands behind them.
 */
export async function queueInitialRepository(account: RepoAccount): Promise<number> {
  const history = await loadHistoryPosts(account.oxyUserId);
  await queueRepoWrites(account, initialRepositoryOps(history));
  return history.length;
}
