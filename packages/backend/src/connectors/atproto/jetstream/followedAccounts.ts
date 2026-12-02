import { distinctRemoteActorUris } from '../../../db/federation/followRepository';

/** How long the followed-account set is reused before it is read again. */
const FOLLOWED_DIDS_TTL_MS = 60_000;

/** The DIDs of every Bluesky account a local account follows. */
export type FollowedBlueskyAccounts = () => Promise<ReadonlySet<string>>;

/** The followed accounts, re-read every minute. */
export function createFollowedBlueskyAccounts(
  load: () => Promise<readonly string[]> = () =>
    distinctRemoteActorUris({ direction: 'outbound', statuses: ['accepted'], network: 'atproto' }),
): FollowedBlueskyAccounts {
  let followed: ReadonlySet<string> = new Set();
  let followedAt = 0;
  return async () => {
    if (Date.now() - followedAt >= FOLLOWED_DIDS_TTL_MS) {
      followed = new Set(await load());
      followedAt = Date.now();
    }
    return followed;
  };
}
