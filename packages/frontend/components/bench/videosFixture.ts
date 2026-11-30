/**
 * The Videos bench (`EXPO_PUBLIC_BLOOM_FIXTURE=videos`, `lib/benchFixture`): the Videos tab's feed,
 * seeded. 60 reels by fictional accounts, in pages of 20 as the tab reads them, each playing one of
 * six short portrait clips bundled in the bench APK's assets (`asset:///bench/reelN.mp4`, copied in
 * by `m1/bin/fixture-build.sh` for that build only). There are no pictures: no avatars and no
 * posters, so nothing is fetched. Deterministic, so the React Native build and the island build
 * draw the same reels in the same order.
 */
import { PostVisibility } from '@mention/shared-types';
import type { HydratedPost, MediaItem, PostUser } from '@mention/shared-types';

const REELS = 60;
const PAGE = 20;
const CLIPS = 6;
const CREATED_AT = '2026-11-01T10:00:00.000Z';

const NAMES = [
  'Ana Ferrer',
  'Bruno Costa',
  'Chiara Lund',
  'Dmitri Haas',
  'Emeka Obi',
  'Fatima Zahra',
  'Goran Petrov',
  'Hana Sato',
  'Iris Moreau',
  'Jonas Berg',
];

const CAPTIONS = [
  'Morning light over the harbour',
  'Tried the new trail today and it did not disappoint. Three hours up, twenty minutes down, and the view at the top was worth every step of it.',
  '',
  'Quick one before the rain',
  'The loop pedal finally behaves. Recorded this in one take, then spent an hour deciding it was fine as it was. #music #live',
  'Studio tour, part two',
  'Nobody told me the ferry was this fast. Holding on to the rail the whole way across and still smiling about it hours later.',
  'Sunday',
];

/**
 * The reader's follows of the fixture's authors, known from the start: every other author is
 * followed, so both follow buttons' states draw (Follow and Following) with no status read.
 */
export const BENCH_FOLLOWS: Record<string, boolean> = Object.fromEntries(
  NAMES.map((_, i) => [`bench-user-${i}`, i % 2 === 0]),
);

function author(i: number): PostUser {
  const name = NAMES[i % NAMES.length] ?? 'Bench';
  return {
    id: `bench-user-${i % NAMES.length}`,
    username: name.toLowerCase().replace(/[^a-z]/g, '_'),
    name: { displayName: name },
    ...(i % 3 === 0 ? { isVerified: true } : {}),
  } as PostUser;
}

function clip(i: number): MediaItem {
  return {
    id: `bench-clip-${i}`,
    type: 'video',
    width: 720,
    height: 1280,
    aspectRatio: 0.5625,
    orientation: 'portrait',
    durationSec: 10,
    url: `asset:///bench/reel${(i % CLIPS) + 1}.mp4`,
  };
}

function reel(i: number): HydratedPost {
  return {
    id: `bench-reel-${i}`,
    user: author(i),
    authors: [],
    content: { text: CAPTIONS[i % CAPTIONS.length] ?? '', media: [clip(i)] },
    attachments: {},
    metadata: {
      visibility: PostVisibility.PUBLIC,
      createdAt: CREATED_AT,
      updatedAt: CREATED_AT,
    },
    engagement: {
      likes: (i * 137) % 2400,
      downvotes: 0,
      reposts: (i * 31) % 90,
      replies: (i * 17) % 140,
      saves: (i * 7) % 40,
      views: 1000 + i * 211,
    },
    viewerState: {
      isOwner: false,
      isCollaborator: false,
      isLiked: i % 5 === 1,
      isDownvoted: false,
      isReposted: false,
      isSaved: i % 7 === 2,
    },
    permissions: { canReply: true, canDelete: false, canPin: false, canViewSources: false },
  } as HydratedPost;
}

/** One page of the seeded feed, as `feedService.getFeed` answers it: the cursor is the next index. */
export function benchVideoPage(cursor?: string): {
  items: HydratedPost[];
  hasMore: boolean;
  nextCursor?: string;
} {
  const start = Math.max(0, Number(cursor) || 0);
  const end = Math.min(REELS, start + PAGE);
  const items: HydratedPost[] = [];
  for (let i = start; i < end; i++) items.push(reel(i));
  return { items, hasMore: end < REELS, nextCursor: end < REELS ? String(end) : undefined };
}
