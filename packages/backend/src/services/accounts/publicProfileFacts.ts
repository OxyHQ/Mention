import type { RemoteProfileStats } from '@mention/shared-types/profile';
import { countAuthorPublicPosts, type AuthorPostCounts } from '../../db/posts/authorPostCounts';
import { loadRemoteProfile } from '../federation/remoteProfileStats';

/** What Mention itself knows about an account, beyond its Oxy profile. */
export interface PublicProfileFacts {
  counts: AuthorPostCounts;
  /**
   * Present only for a federated account: the origin's own totals and join
   * date, each omitted when unknown. See `remoteProfileStats`.
   */
  remote?: RemoteProfileStats;
  /**
   * A federated account's HTML profile page on its origin, when its actor named
   * one (see `loadRemoteProfile`). Read by the web shell's canonical only; the
   * profile API does not send it.
   */
  originPageUrl?: string;
}

/**
 * The account's public post counts and, for a federated account, its origin's
 * figures — read together, by the profile page's stats and by the profile's
 * structured data, so a reader and a search engine are told the same numbers.
 */
export async function loadPublicProfileFacts(oxyUserId: string): Promise<PublicProfileFacts> {
  // Side by side rather than one after the other; a local account has no
  // actor row and gets no `remote` block.
  const [counts, remote] = await Promise.all([
    countAuthorPublicPosts(oxyUserId),
    loadRemoteProfile(oxyUserId),
  ]);
  return {
    counts,
    ...(remote ? { remote: remote.stats } : {}),
    ...(remote?.pageUrl ? { originPageUrl: remote.pageUrl } : {}),
  };
}
