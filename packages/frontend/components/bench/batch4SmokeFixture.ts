/**
 * The sample data the batch 4 smoke screen (`Batch4SmokeEntry`) draws its 28 `.bloom` views with.
 *
 * Batch 1's viewer, people and query client (`batch1SmokeFixture`) are reused: the same signed-in
 * stand-in, and a client that never reads a seeded query again. What batch 4 adds:
 *
 * - its queries, seeded into that client (`createBatch4SmokeQueryClient`);
 * - the SDK reads its views make, answered without the network (`BATCH4_OXY_ANSWERS`);
 * - the stand-ins it installs while it is on screen and removes after (`installBatch4StandIns`):
 *   the people its rows name, in the account's data store, and the engagement list's likes and
 *   reposts, which are direct reads rather than queries.
 *
 * Smoke only (`EXPO_PUBLIC_SMOKE=batch4`); never merged.
 */
import type { QueryClient } from '@tanstack/react-query';
import type {
  CommunityNoteSummary,
  HydratedPost,
  Lane,
  MembershipContent,
  MembershipTier,
  PostUser,
  PrivateMentionConversation,
  PrivateMentionConversationsResponse,
} from '@mention/shared-types';
import type { User } from '@oxy.so/core';
import { type Store, withStore } from '@oxy.so/bloom-data';
import type { ActivityHeatmapDay } from '@oxy.so/bloom/activity-heatmap';
import { User as UserEntity } from '@oxy.so/services/ui/client';
import type { CommunityNoteEntry } from '@/components/CommunityNotes/CommunityNotesScreen.bloom';
import { makeRow } from '@/components/Feed/__perf__/fixtures';
import type { ProfileData } from '@/hooks/useProfileData';
import { DEFAULT_RECOMMENDATION_FILTERS } from '@/lib/recommendationFilters';
import { viewerQueryKeys } from '@/lib/viewerQueryKeys';
import type { UserSettingsResponse } from '@/lib/viewerSettings';
import { feedService } from '@/services/feedService';

import {
  ANA,
  LUIS,
  MEI,
  NOW,
  OMAR,
  SARA,
  SMOKE_VIEWER,
  hoursAgo,
  newSmokeQueryClient,
  postUser,
} from './batch1SmokeFixture';

export { SMOKE_VIEWER } from './batch1SmokeFixture';

const viewer = SMOKE_VIEWER.id;

/** A post as the feed hands it over (`__perf__/fixtures`), written by `author`. */
export function post(seed: string, author: User, text: string): HydratedPost {
  const row = makeRow('text', seed);
  return {
    ...row,
    id: `smoke-post-${seed}`,
    user: postUser(author),
    content: { text },
    metadata: { ...row.metadata, createdAt: hoursAgo(3), updatedAt: hoursAgo(3) },
  };
}

// ---------------------------------------------------------------------------------------------
// notifications/private-mentions: two conversations with people in the data store.

const PRIVATE_MENTIONS: PrivateMentionConversation[] = [
  {
    rootId: 'smoke-private-1',
    lastActivityAt: hoursAgo(1),
    postCount: 3,
    participantIds: [ANA.id, LUIS.id],
    latestPost: post('private-1', ANA, 'Only the three of us can read this thread.'),
  },
  {
    rootId: 'smoke-private-2',
    lastActivityAt: hoursAgo(26),
    postCount: 1,
    participantIds: [MEI.id],
    latestPost: post('private-2', MEI, 'Sending you the draft privately.'),
  },
];
const PRIVATE_MENTIONS_PAGE: PrivateMentionConversationsResponse = {
  items: PRIVATE_MENTIONS,
  hasMore: false,
};

// ---------------------------------------------------------------------------------------------
// AccountInfoScreen and ProfilePreview: a person with an about page worth reading.

/** `/@ines/about` and the hover card: a person Oxy answers for (`users.byUsername`). */
export const SMOKE_ABOUT_PERSON = {
  id: 'smoke-ines',
  username: 'ines',
  name: { displayName: 'Inés Okafor' },
  kind: 'personal',
  color: '#0891b2',
  bio: 'Writes the release notes nobody reads, and reads the ones nobody writes.',
  createdAt: '2024-03-14T09:00:00.000Z',
  primaryLocation: 'Lisbon, Portugal',
  links: ['https://ines.example.org'],
  pronouns: 'she_her',
  followersCount: 1280,
  followingCount: 312,
  trustScore: 72,
} as unknown as User;

/** The hover card's activity graph: a few days with posts in the last 119. */
const ACTIVITY: ActivityHeatmapDay[] = [1, 2, 3, 5, 8, 13, 21, 34].map((daysAgo, index) => ({
  date: new Date(NOW - daysAgo * 86_400_000).toISOString().slice(0, 10),
  count: (index % 4) + 1,
}));

/** ProfileMoreMenu: the profile its "…" button is about (the menu itself opens on press). */
export const SMOKE_MENU_PROFILE = {
  id: OMAR.id,
  username: OMAR.username ?? 'omar',
  name: OMAR.name,
  kind: 'personal',
  design: { displayName: OMAR.name?.displayName ?? 'Omar Haddad' },
} as ProfileData;

// ---------------------------------------------------------------------------------------------
// Community notes.

function note(
  id: string,
  text: string,
  sourceUrls: string[],
  status: CommunityNoteSummary['status'],
  viewerRating?: CommunityNoteSummary['viewerRating'],
): CommunityNoteSummary {
  return { id, text, sourceUrls, status, createdAt: hoursAgo(5), viewerRating };
}

/** Long, with two sources. */
const SMOKE_NOTE_LONG = note(
  'smoke-note-long',
  'The photo in this post is from a 2019 flood in another country, not from this week. The ' +
    'original agency caption names the place and the date, and a reverse image search finds it ' +
    'published years before the event the post describes.',
  ['https://www.example.org/archive/flood-2019', 'https://news.example.com/fact-check/photo'],
  'shown',
);
/** One source, waiting for ratings. */
const SMOKE_NOTE_SHORT = note(
  'smoke-note-short',
  'The quoted figure is per month, not per year.',
  ['https://stats.example.gov/table-4'],
  'needs_ratings',
);
const NOTE_RATED = note(
  'smoke-note-rated',
  'This account is a parody and says so in its bio.',
  [],
  'shown',
  'helpful',
);
const NOTE_WRITTEN = note(
  'smoke-note-written',
  'The video is sped up; the original runs twice as long.',
  ['https://video.example.net/original'],
  'not_shown',
);

export const SMOKE_NOTES_TO_RATE: CommunityNoteEntry[] = [
  {
    post: post('note-1', ANA, 'This photo shows the flood from this week.'),
    note: SMOKE_NOTE_LONG,
  },
  {
    post: post('note-2', LUIS, 'Rents went up 2,000 a year here.'),
    note: SMOKE_NOTE_SHORT,
  },
];
export const SMOKE_NOTES_RATED: CommunityNoteEntry[] = [
  { post: post('note-3', MEI, 'Breaking: the moon is cheese.'), note: NOTE_RATED },
];
export const SMOKE_NOTES_WRITTEN: CommunityNoteEntry[] = [
  { post: post('note-4', SARA, 'Watch how fast this crowd moves.'), note: NOTE_WRITTEN },
];

// ---------------------------------------------------------------------------------------------
// Compose sheets.

/** CommunityPickerSheet: two communities the viewer joined, one hosted elsewhere. */
const JOINED_COMMUNITIES: PostUser[] = [
  {
    id: 'smoke-community-bloom',
    username: 'bloomdev',
    name: { displayName: 'Bloom developers' },
    kind: 'community',
  } as PostUser,
  {
    id: 'smoke-community-hermes',
    username: 'hermes',
    name: { displayName: 'Hermes engine' },
    kind: 'community',
    isFederated: true,
    instance: 'lemmy.example',
  } as PostUser,
];
export const SMOKE_SELECTED_COMMUNITY_ID = JOINED_COMMUNITIES[0].id;

/** LanePickerSheet: the viewer's lanes, at post counts 1 and 4 (both plural forms). */
function lane(id: string, name: string, postCount: number): Lane {
  return {
    id,
    ownerId: viewer,
    name,
    displayMode: 'tab',
    createdAt: hoursAgo(400),
    updatedAt: hoursAgo(40),
    postCount,
  };
}
const OWNED_LANES: Lane[] = [
  lane('smoke-lane-releases', 'Releases', 1),
  lane('smoke-lane-notes', 'Field notes', 4),
];
export const SMOKE_SELECTED_LANE_ID = OWNED_LANES[1].id;

// ---------------------------------------------------------------------------------------------
// Memberships.

export const SMOKE_MEMBERSHIP_COMMUNITY_ID = 'smoke-membership-community';

/** A members' post with a poll still open and one attachment, written by someone else. */
export const SMOKE_MEMBERSHIP_CONTENT: MembershipContent = {
  id: 'smoke-membership-content',
  communityId: SMOKE_MEMBERSHIP_COMMUNITY_ID,
  authorOxyUserId: ANA.id,
  kind: 'poll',
  teaser: null,
  requiredTierIds: ['smoke-tier-free'],
  createdAt: hoursAgo(12),
  title: 'Which build do we ship first?',
  body: 'Members vote; the winner goes out on Friday.',
  parentContentId: null,
  media: [{ id: 'smoke-media-1', mime: 'application/pdf', size: 48_213 }],
  poll: {
    endsAt: new Date(NOW + 3 * 86_400_000).toISOString(),
    options: [
      { id: 'smoke-option-android', text: 'Android', votes: 12 },
      { id: 'smoke-option-web', text: 'Web', votes: 7 },
    ],
    selectedOptionId: 'smoke-option-android',
  },
};

export const SMOKE_MEMBERSHIP_TIER: MembershipTier = {
  id: 'smoke-tier-free',
  communityId: SMOKE_MEMBERSHIP_COMMUNITY_ID,
  name: 'Readers',
  description: 'Read member posts and vote in polls.',
  kind: 'free',
  status: 'draft',
  benefits: ['content_read', 'polls_vote'],
};

// ---------------------------------------------------------------------------------------------
// Posts.

/** CollaboratorsList: a post's three authors. */
export const SMOKE_COLLABORATORS: PostUser[] = [ANA, LUIS, MEI].map(postUser);

/** EngagementList: who liked and who reposted (a direct read, stood in for while on screen). */
const LIKERS: PostUser[] = [ANA, LUIS, MEI, OMAR].map(postUser);
const REPOSTERS: PostUser[] = [SARA].map(postUser);
export const SMOKE_ENGAGED_POST_ID = 'smoke-engaged-post';

// ---------------------------------------------------------------------------------------------
// Settings.

const SETTINGS: UserSettingsResponse = {
  privacy: {
    showOnlineStatus: true,
    profileVisibility: 'followers_only',
    hideLikeCounts: false,
    hideShareCounts: false,
    hideReplyCounts: false,
    hideSaveCounts: false,
    allowTags: true,
    allowMentions: true,
    showSensitiveContent: false,
    searchEngineIndexing: true,
    showLikes: true,
    showInTrends: true,
  },
} as UserSettingsResponse;

/** PodcastSaveButton: one show saved, one not. */
export const SMOKE_SAVED_PODCAST_ID = 'smoke-podcast-saved';
export const SMOKE_UNSAVED_PODCAST_ID = 'smoke-podcast-unsaved';

// ---------------------------------------------------------------------------------------------
// The SDK reads batch 4's views make, answered in place.

const PEOPLE = [ANA, LUIS, MEI, OMAR, SARA, SMOKE_ABOUT_PERSON];

/**
 * Answers for `oxyServices`, by member path (`users.byUsername`). Every other member is the
 * app's own, so a read nobody answered still shows up (in the smoke test, as a network call).
 */
export const BATCH4_OXY_ANSWERS = {
  users: {
    async byUsername(username: string) {
      const found = PEOPLE.find((user) => user.username === username);
      if (found) return found;
      throw Object.assign(new Error(`smoke: no such account @${username}`), { status: 404 });
    },
    async getMany(ids: string[]) {
      return PEOPLE.filter((user) => ids.includes(user.id));
    },
  },
};

// ---------------------------------------------------------------------------------------------
// The query client.

/** Batch 4's client: every query its views read already answered. */
export function createBatch4SmokeQueryClient(): QueryClient {
  const client = newSmokeQueryClient();

  // notifications/private-mentions
  client.setQueryData(viewerQueryKeys.privateMentions(viewer), {
    pages: [PRIVATE_MENTIONS_PAGE],
    pageParams: [undefined],
  });
  const participantIds = [
    ...new Set(PRIVATE_MENTIONS.flatMap((item) => item.participantIds)),
  ].sort();
  client.setQueryData(
    viewerQueryKeys.privateMentionParticipants(viewer, participantIds),
    PEOPLE.filter((user) => participantIds.includes(user.id)),
  );

  // AccountInfoScreen and ProfilePreview: the person's appearance (none set) and activity.
  client.setQueryData(viewerQueryKeys.appearanceForUser(viewer, SMOKE_ABOUT_PERSON.id), null);
  client.setQueryData(viewerQueryKeys.postActivity(viewer, SMOKE_ABOUT_PERSON.id), ACTIVITY);

  // CommunityPickerSheet and LanePickerSheet
  client.setQueryData(viewerQueryKeys.joinedCommunities(viewer), JOINED_COMMUNITIES);
  client.setQueryData(viewerQueryKeys.ownedLanes(viewer), OWNED_LANES);

  // PodcastSaveButton
  client.setQueryData(viewerQueryKeys.syraPodcastSubscriptions(viewer), [SMOKE_SAVED_PODCAST_ID]);

  // privacy settings: the viewer's settings and suggestion filters
  client.setQueryData(viewerQueryKeys.settings(viewer), SETTINGS);
  client.setQueryData(
    viewerQueryKeys.recommendationFilters(viewer),
    DEFAULT_RECOMMENDATION_FILTERS,
  );

  return client;
}

// ---------------------------------------------------------------------------------------------
// Stand-ins installed while the screen is on.

/**
 * Installs what the screen's views read outside its query client, and returns how to put the app
 * back. Called before the first draw, so no view reads the app's own.
 */
export function installBatch4StandIns(store: Store): () => void {
  const undo: (() => void)[] = [];

  // The people rows name, in the account's data store (the SDK's `User`).
  withStore(store, () => {
    for (const user of PEOPLE) UserEntity.put(user as never);
  });

  // EngagementList reads its first page directly, not through a query.
  const getPostLikes = feedService.getPostLikes;
  const getPostReposts = feedService.getPostReposts;
  feedService.getPostLikes = async () => ({
    users: LIKERS,
    hasMore: false,
    totalCount: LIKERS.length,
    origin: false,
  });
  feedService.getPostReposts = async () => ({
    users: REPOSTERS,
    hasMore: false,
    totalCount: REPOSTERS.length,
    origin: false,
  });
  undo.push(() => {
    feedService.getPostLikes = getPostLikes;
    feedService.getPostReposts = getPostReposts;
  });

  return () => {
    for (const step of undo.reverse()) step();
  };
}
