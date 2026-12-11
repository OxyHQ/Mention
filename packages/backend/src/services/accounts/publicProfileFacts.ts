import type { RemoteProfileStats } from '@mention/shared-types/profile';
import type { ProfileLayout } from '@mention/shared-types/profileUrls';
import { loadStoredProfileLayout } from '../../db/userProfile/userSettingsRepository';
import { countAuthorPublicPosts, type AuthorPostCounts } from '../../db/posts/authorPostCounts';
import { loadRemoteProfileStats } from '../federation/remoteProfileStats';

/** What Mention itself knows about an account, beyond its Oxy profile. */
export interface PublicProfileFacts {
  counts: AuthorPostCounts;
  /**
   * Present only for a federated account: the origin's own totals and join
   * date, each omitted when unknown. See `remoteProfileStats`.
   */
  remote?: RemoteProfileStats;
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
    loadRemoteProfileStats(oxyUserId),
  ]);
  return { counts, ...(remote ? { remote } : {}) };
}

/**
 * The layout the account chose for its public page (`standard` or
 * `publication`), or `undefined` when it chose none — the reader resolves the
 * default from the account's kind (`resolveProfileLayout`). Public presentation,
 * read by the web shell for the page's first frame and structured data.
 */
export function loadPublicProfileLayout(oxyUserId: string): Promise<ProfileLayout | undefined> {
  return loadStoredProfileLayout(oxyUserId);
}
