/**
 * The sample data the batch 1 smoke screen (`Batch1SmokeEntry`) draws its 16 `.bloom` views
 * with: a signed-in viewer that exists only on this screen, and every query those views read,
 * seeded into the screen's own React Query client so none of them reads the network.
 *
 * Smoke only (`EXPO_PUBLIC_SMOKE=batch1`); never merged.
 */
import { QueryClient } from '@tanstack/react-query';
import type { ChannelWritersResponse, PostUser } from '@mention/shared-types';
import type { RemoteProfileMove } from '@mention/shared-types/profile';
import { TopicSource, TopicType, type TopicData, type User } from '@oxy.so/core';
import type { FollowStatus } from '@oxy.so/contracts';
import type { Draft } from '@/hooks/useDrafts';
import type { FollowedTopic } from '@/hooks/useTopicFollows';
import { deriveExcludeTypes, type ProfileData } from '@/lib/recommendations';
import { DEFAULT_RECOMMENDATION_FILTERS } from '@/lib/recommendationFilters';
import { publicQueryKeys, viewerQueryKeys } from '@/lib/viewerQueryKeys';
import type { UserSettingsResponse } from '@/lib/viewerSettings';
import { topicFollowUri } from '@/services/followGraph';

export const NOW = Date.parse('2026-11-30T12:00:00Z');
export const hoursAgo = (hours: number) => new Date(NOW - hours * 3_600_000).toISOString();

/**
 * The viewer the smoke screen signs in as. An organization, so the supervision gate in front of
 * the profile-visibility page knows its answer without asking Oxy (`useSupervisionState`).
 */
export const SMOKE_VIEWER = {
  id: 'smoke-viewer',
  username: 'smoke',
  name: { displayName: 'Smoke Tester' },
  kind: 'organization',
} as unknown as User;

export function person(id: string, username: string, displayName: string, color?: string): User {
  return { id, username, name: { displayName }, kind: 'personal', color } as unknown as User;
}

export const ANA = person('smoke-ana', 'ana', 'Ana Ruiz', '#e11d48');
export const LUIS = person('smoke-luis', 'luis', 'Luis Pérez', '#2563eb');
export const MEI = person('smoke-mei', 'mei', 'Mei Chen', '#16a34a');
export const OMAR = person('smoke-omar', 'omar', 'Omar Haddad', '#d97706');
export const SARA = person('smoke-sara', 'sara', 'Sara Lind', '#7c3aed');

export const postUser = (user: User): PostUser => ({
  id: user.id,
  username: user.username ?? '',
  name: { displayName: user.name?.displayName },
});

// ---------------------------------------------------------------------------------------------
// DraftPreview: `remainingThreadItems` is `draft.threadItems.length`, the count of
// `compose.draftPreviewThread`. One draft per plural form.

function threadItem(index: number) {
  return {
    id: `smoke-thread-${index}`,
    text: `Thread post ${index + 2}`,
    mediaIds: [],
    pollOptions: [],
    showPollCreator: false,
    location: null,
    mentions: [],
  };
}

/** A thread draft whose preview says `{count}` more posts follow. */
export function smokeDraft(remaining: number): Draft {
  return {
    id: `smoke-draft-${remaining}`,
    postContent: `A smoke-test draft followed by ${remaining} more`,
    mediaIds: [],
    pollOptions: [],
    showPollCreator: false,
    location: null,
    mentions: [],
    threadItems: Array.from({ length: remaining }, (_, index) => threadItem(index)),
    postingMode: 'thread',
    createdAt: NOW,
    updatedAt: NOW,
  };
}

// ---------------------------------------------------------------------------------------------
// FollowedByRow: with two named mutuals the `many` form's count is `total - 2`.

/** A profile whose mutuals total `total`: 3 says "and 1 other", 5 says "and 3 others". */
export function smokeFollowedByProfile(total: number): { profileId: string; username: string } {
  return { profileId: `smoke-profile-mutuals-${total}`, username: `mutuals${total}` };
}
const FOLLOWED_BY_TOTALS = [3, 5];

// ---------------------------------------------------------------------------------------------
// The rest.

export const SMOKE_MOVED_TO: RemoteProfileMove = {
  handle: 'smoke@example.social',
  actorUri: 'https://example.social/users/smoke',
};

export const SMOKE_CHANNEL_ID = 'smoke-channel';

const WRITERS: ChannelWritersResponse = {
  writers: [
    { writer: postUser(ANA), lastPostAt: hoursAgo(2) },
    { writer: postUser(LUIS), lastPostAt: hoursAgo(30) },
    { writer: postUser(MEI), lastPostAt: hoursAgo(24 * 9) },
  ],
};

const RECOMMENDATIONS: ProfileData[] = [OMAR, SARA, MEI, LUIS, ANA].map((user) => ({
  id: user.id,
  username: user.username,
  name: { displayName: user.name?.displayName ?? '' },
  color: user.color ?? undefined,
}));

function topic(slug: string, displayName: string): TopicData {
  return {
    _id: `smoke-topic-${slug}`,
    name: slug,
    slug,
    displayName,
    description: '',
    type: TopicType.CATEGORY,
    source: TopicSource.SEED,
    aliases: [],
    isActive: true,
    createdAt: hoursAgo(1000),
    updatedAt: hoursAgo(1000),
  };
}
const TOPICS = [
  topic('technology', 'Technology'),
  topic('science', 'Science'),
  topic('music', 'Music'),
  topic('sports', 'Sports'),
];
const FOLLOWING: FollowStatus = {
  relationshipId: 'smoke-relationship',
  globalState: 'active',
  applicationMode: 'inherit',
  effectiveState: 'following',
};
const NOT_FOLLOWING: FollowStatus = {
  globalState: 'none',
  applicationMode: 'inherit',
  effectiveState: 'not_following',
};

const SETTINGS: UserSettingsResponse = {
  privacy: {
    showOnlineStatus: true,
    profileVisibility: 'followers_only',
    hideLikeCounts: true,
    hideShareCounts: false,
    hideReplyCounts: true,
    hideSaveCounts: false,
    allowTags: true,
    allowMentions: false,
  },
} as UserSettingsResponse;

/**
 * A smoke screen's own React Query client, before any answer is seeded. Nothing refetches on
 * mount, focus, reconnect or interval, and nothing retries: a seeded query is never read again,
 * whatever its own options say, so the screen reads no network unless the tester presses
 * something that writes. A query left unseeded still reads once (and the smoke test sees it).
 */
export function newSmokeQueryClient(): QueryClient {
  const client = new QueryClient({
    defaultOptions: {
      queries: {
        retry: false,
        staleTime: Number.POSITIVE_INFINITY,
        gcTime: Number.POSITIVE_INFINITY,
        refetchOnMount: false,
        refetchOnWindowFocus: false,
        refetchOnReconnect: false,
      },
      mutations: { retry: false },
    },
  });
  // A view's own options (a 30-second `refetchInterval`, `staleTime: 0`) win over the client's
  // defaults; these win over the view's.
  const resolve = client.defaultQueryOptions.bind(client);
  client.defaultQueryOptions = ((options: Parameters<typeof resolve>[0]) => ({
    ...resolve(options),
    staleTime: Number.POSITIVE_INFINITY,
    refetchInterval: false,
    refetchOnMount: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    retry: false,
  })) as typeof client.defaultQueryOptions;
  return client;
}

/** The batch 1 screen's client, every query its views read already answered. */
export function createSmokeQueryClient(): QueryClient {
  const client = newSmokeQueryClient();
  const viewer = SMOKE_VIEWER.id;

  for (const total of FOLLOWED_BY_TOTALS) {
    client.setQueryData(
      viewerQueryKeys.mutualFollowers(viewer, smokeFollowedByProfile(total).profileId),
      { mutuals: [ANA, LUIS, MEI], total },
    );
  }

  client.setQueryData(viewerQueryKeys.channelWriters(viewer, SMOKE_CHANNEL_ID), {
    pages: [WRITERS],
    pageParams: [undefined],
  });

  client.setQueryData(
    viewerQueryKeys.recommendationFilters(viewer),
    DEFAULT_RECOMMENDATION_FILTERS,
  );
  client.setQueryData(
    viewerQueryKeys.recommendations(
      viewer,
      deriveExcludeTypes(DEFAULT_RECOMMENDATION_FILTERS).join(','),
    ),
    RECOMMENDATIONS,
  );

  const followingIds = [ANA.id, LUIS.id, MEI.id];
  client.setQueryData(viewerQueryKeys.viewerFollowing(viewer), { followingIds });
  client.setQueryData(viewerQueryKeys.followingProfiles(viewer, followingIds), [ANA, LUIS, MEI]);

  client.setQueryData(publicQueryKeys.topicCatalogue(''), TOPICS);
  client.setQueryData(
    viewerQueryKeys.followedTopics(viewer),
    new Map<string, FollowedTopic>(
      TOPICS.map((entry, index) => [
        topicFollowUri(entry.slug),
        { targetId: `smoke-target-${entry.slug}`, status: index < 2 ? FOLLOWING : NOT_FOLLOWING },
      ]),
    ),
  );

  // TopicPicker asks the catalogue what is related to the chosen topics (#2258): none, offline.
  for (const entry of TOPICS) client.setQueryData(publicQueryKeys.topicRelated(entry.slug), []);

  client.setQueryData(viewerQueryKeys.settings(viewer), SETTINGS);
  return client;
}
