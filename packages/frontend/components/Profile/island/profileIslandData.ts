/**
 * What crosses from React Native's Profile into the `ProfileIsland` Compose island (Bloom ADR
 * 0003), as JSON: the shapes of `Sources/ProfileIsland/ProfileData.bloom`. The rows are the
 * feed's (`FeedIslandPost`); the summary is everything `ProfileContent` and `ProfileHeader` draw
 * above the tab strip, already in the reader's language.
 */
import type { HydratedPost } from '@mention/shared-types';
import type { FeedRow } from '@/components/Feed/feedRows';
import {
  type FeedIslandPost,
  type FeedIslandRun,
  type IslandPostOptions,
  feedIslandAvatar,
  feedIslandPosts,
  islandLinkifiedRuns,
  islandPost,
} from '@/components/Feed/island/feedIslandData';

export interface ProfileIslandStat {
  key: string;
  count: string;
  label: string;
  pressable: boolean;
}

export interface ProfileIslandTab {
  key: string;
  label: string;
}

export interface ProfileIslandLabels {
  editProfile: string;
  follow: string;
  following: string;
  followsYou: string;
  /** The pinned post's context line (PostItem's `post.pinned`). */
  pinned: string;
}

export interface ProfileIslandSummary {
  name: string;
  handle: string;
  /** Oxy's reputation level, 0 to 4 (`TrustBadge`). */
  trustLevel: number;
  isFederated: boolean;
  avatar?: string;
  banner?: string;
  own: boolean;
  following: boolean;
  /** A signed-in reader on another's profile: the follow is drawn. */
  canFollow: boolean;
  canInteract: boolean;
  canMessage: boolean;
  subscribed: boolean;
  /** Another's profile, not a federated account's: the poke (`usePoke`). */
  canPoke: boolean;
  poked: boolean;
  followsYou: boolean;
  bio: FeedIslandRun[];
  stats: ProfileIslandStat[];
  location?: string;
  joined?: string;
  followedBy?: string;
  followedByAvatars: string[];
  labels: ProfileIslandLabels;
}

export interface ProfileIslandProps {
  summary?: ProfileIslandSummary;
  tabs: ProfileIslandTab[];
  active: string;
  pinned?: FeedIslandPost;
  posts: FeedIslandPost[];
  topInset: number;
  bottomInset: number;
  videoMuted: boolean;
}

/** A bio longer than this is cut, with "Read more" (`ProfileContent`'s `BIO_COLLAPSE_CHARS`). */
export const BIO_COLLAPSE_CHARS = 200;

/** The bio's runs: whole, or cut at the collapse with a "Read more" run (`kind: 'more'`, `href: 'bio'`). */
export function profileIslandBio(
  bio: string,
  expanded: boolean,
  readMore: string,
): FeedIslandRun[] {
  const text = bio.trim();
  if (!text) return [];
  if (expanded || text.length <= BIO_COLLAPSE_CHARS) return islandLinkifiedRuns(text);
  const cut = islandLinkifiedRuns(`${text.slice(0, BIO_COLLAPSE_CHARS).trimEnd()}…`);
  cut.push({ text: ` ${readMore}`, kind: 'more', href: 'bio', style: '', underline: false });
  return cut;
}

export { feedIslandAvatar };

/** The posts tab's rows, the pinned post left out (it is drawn first, as `leadingPostId` does). */
export function profileIslandPosts(
  rows: readonly FeedRow[],
  pinnedId?: string,
  reader?: IslandPostOptions['reader'],
): FeedIslandPost[] {
  const posts = feedIslandPosts(rows, reader);
  return pinnedId ? posts.filter((p) => p.id !== pinnedId) : posts;
}

export function profileIslandPinned(
  post: HydratedPost | null | undefined,
  reader?: IslandPostOptions['reader'],
): FeedIslandPost | undefined {
  return post ? islandPost(post, { reader }) : undefined;
}
