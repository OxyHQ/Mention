/**
 * The sample data the batch 3 smoke screen (`Batch3SmokeEntry`) draws its 26 `.bloom` views with.
 *
 * Batch 1's viewer, people and query client (`batch1SmokeFixture`) are reused: the same signed-in
 * stand-in, and a client that never reads a seeded query again. What batch 3 adds:
 *
 * - its queries, seeded into that client (`createBatch3SmokeQueryClient`);
 * - the SDK reads its views make, answered without the network (`BATCH3_OXY_ANSWERS`);
 * - the stand-ins it installs while it is on screen and removes after (`installBatch3StandIns`):
 *   the people its rows name, in the account's data store; the trends the feed band reads, with
 *   its poll stopped; the starter packs list, which is a direct read rather than a query; the
 *   feed and trend telemetry, which a smoke screen must not send; and, where the feed reads
 *   SQLite (native), the trend feed `feeds/view` opens.
 *
 * Smoke only (`EXPO_PUBLIC_SMOKE=batch3`); never merged.
 */
import type { QueryClient } from '@tanstack/react-query';
import type {
  HydratedPost,
  PrivateMentionConversation,
  PrivateMentionConversationsResponse,
} from '@mention/shared-types';
import type { StorefrontState } from '@mention/shared-types/commerce';
import type { User } from '@oxy.so/core';
import { type Store, withStore } from '@oxy.so/bloom-data';
import { User as UserEntity } from '@oxy.so/services/ui/client';
import { makeRow } from '@/components/Feed/__perf__/fixtures';
import { buildFeedKey, isDbAvailable, setFeedItems } from '@/db';
import { toFeedItem } from '@/db/feedItem';
import type { Trend } from '@/interfaces/Trend';
import { publicQueryKeys, viewerQueryKeys } from '@/lib/viewerQueryKeys';
import type { AccountInsights, EngagementRatios } from '@/services/insightsService';
import { feedService } from '@/services/feedService';
import { starterPacksService, type StarterPackSummary } from '@/services/starterPacksService';
import { trendingService } from '@/services/trendingService';
import type { FeedQueryData } from '@/stores/feedQueryCache';
import { usePostsStore } from '@/stores/postsStore';
import { useTrendsStore } from '@/stores/trendsStore';
import type { NotificationListItem } from '@/utils/groupNotifications';
import type { MentionData } from '@/utils/mentions';

import {
  ANA,
  LUIS,
  MEI,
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
function post(seed: string, author: User, text: string): HydratedPost {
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
// Routes.

/** `/c/[username]/shop`: a channel, whose storefront is not connected (see the screen). */
export const SMOKE_SHOP_CHANNEL = {
  id: 'smoke-shop-channel',
  username: 'smokeshop',
  name: { displayName: 'Smoke Shop' },
  kind: 'channel',
} as unknown as User;
const SHOP_STOREFRONT: StorefrontState = { state: 'disconnected' };

/**
 * `/feeds/view`: a trend descriptor opens straight through the feed engine. Its own key, so the
 * posts written for it (SQLite, native) never land in a feed the app reads.
 */
export const SMOKE_TREND_DESCRIPTOR = 'trend|smoke-fixture';
const TREND_POSTS = [
  post('trend-1', ANA, 'Bloom batch 3 reads well on a small phone. #smokefixture'),
  post('trend-2', LUIS, 'The trend feed draws without a network. #smokefixture'),
  post('trend-3', MEI, 'Third post in the sample trend. #smokefixture'),
];

/** `/p/[id]/quotes`: the posts quoting `SMOKE_QUOTED_POST_ID`. */
export const SMOKE_QUOTED_POST_ID = 'smoke-quoted-post';
const QUOTE_POSTS = [
  post('quote-1', OMAR, 'Quoting this because it is right.'),
  post('quote-2', SARA, 'Adding context to the quoted post.'),
];

function feedData(items: HydratedPost[]): FeedQueryData {
  return { pages: [{ items, hasMore: false, pending: false }], pageParams: [undefined] };
}

/** `/insights` and `WeeklyRecapContent`: a week, `days` the dates the viewer published on. */
export function smokeInsights(days: string[]): AccountInsights {
  return {
    period: { startDate: '2026-11-23T00:00:00.000Z', endDate: '2026-11-29T23:59:59.000Z', days: 7 },
    overview: {
      totalPosts: days.length * 2,
      totalViews: 1840,
      totalInteractions: 212,
      engagementRate: 11.5,
      averageEngagementPerPost: 26.5,
    },
    interactions: { likes: 140, replies: 38, boosts: 24, shares: 10 },
    dailyBreakdown: days.map((date, index) => ({
      date: `${date}T00:00:00.000Z`,
      views: 200 + index * 90,
      likes: 20 + index * 4,
      replies: 5 + index,
      boosts: 3 + index,
      interactions: 28 + index * 6,
    })),
    topPosts: [
      {
        postId: 'smoke-post-recap-1',
        views: 620,
        likes: 48,
        replies: 12,
        boosts: 9,
        engagement: 69,
        createdAt: `${days[0]}T09:00:00.000Z`,
      },
    ],
    postsByType: { text: days.length, image: days.length - 1, video: 1, poll: 0 },
  };
}
/** One day published: `insights.dayCount` and `publishedDayRatio` at count 1. */
export const SMOKE_RECAP_ONE_DAY = smokeInsights(['2026-11-25']);
/** Three days in a row and one more: streak 3, 4 active days. */
export const SMOKE_RECAP_STREAK = smokeInsights([
  '2026-11-23',
  '2026-11-24',
  '2026-11-25',
  '2026-11-28',
]);
export const SMOKE_RECAP_TOP_POSTS = [
  post('recap-1', SMOKE_VIEWER, 'My most read post this week, drawn as the recap shows it.'),
];
const ENGAGEMENT: EngagementRatios = {
  period: SMOKE_RECAP_STREAK.period,
  ratios: { engagementRate: 11.5, likeRate: 7.6, replyRate: 2.1, boostRate: 1.3, shareRate: 0.5 },
  averages: { viewsPerPost: 230, engagementPerPost: 26.5 },
  totals: {
    posts: 8,
    views: 1840,
    interactions: 212,
    likes: 140,
    replies: 38,
    boosts: 24,
    shares: 10,
  },
};

/** `/notifications/private-mentions`: two conversations with people in the data store. */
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

/** `/starter-packs`: the viewer's own packs (a direct read, stood in for while on screen). */
const STARTER_PACKS: StarterPackSummary[] = [
  {
    _id: 'smoke-pack-1',
    name: 'Bloom builders',
    description: 'People shipping Bloom apps',
    ownerOxyUserId: SMOKE_VIEWER.id,
    memberOxyUserIds: [ANA.id, LUIS.id, MEI.id],
    memberCount: 3,
    useCount: 1,
    creator: { id: SMOKE_VIEWER.id, username: 'smoke', displayName: 'Smoke Tester' },
    createdAt: hoursAgo(100),
  },
  {
    _id: 'smoke-pack-2',
    name: 'Fediverse friends',
    ownerOxyUserId: SMOKE_VIEWER.id,
    memberOxyUserIds: [OMAR.id, SARA.id],
    memberCount: 2,
    useCount: 12,
    creator: { id: SMOKE_VIEWER.id, username: 'smoke', displayName: 'Smoke Tester' },
    createdAt: hoursAgo(300),
  },
];

// ---------------------------------------------------------------------------------------------
// Components.

/** `ComposeMentionSummary`: two people picked in the body, one more by a pasted profile link. */
export const SMOKE_MENTION_LINK = 'https://mention.earth/@mei';
export const SMOKE_MENTIONS: MentionData[] = [ANA, LUIS].map((user) => ({
  userId: user.id,
  username: user.username ?? '',
  displayName: user.name?.displayName ?? '',
}));
export const SMOKE_MENTION_TEXTS = [
  `Plans for Friday with [mention:${ANA.id}] and [mention:${LUIS.id}]`,
  `Also asking ${SMOKE_MENTION_LINK}`,
];
const LINK_MENTIONS: MentionData[] = [
  { userId: MEI.id, username: MEI.username ?? '', displayName: MEI.name?.displayName ?? '' },
];

/** `TrendingTopicsInterstitial`: the trends the global store holds. */
const TRENDS: Trend[] = ['Bloom', 'Hermes', 'Fediverse', 'Expo', 'Release'].map((label, index) => ({
  id: `smoke-trend-${index + 1}`,
  type: 'hashtag',
  text: label.toLowerCase(),
  displayName: label,
  hashtag: `#${label.toLowerCase()}`,
  description: '',
  score: 100 - index,
  volume: 1200 - index * 150,
  momentum: 0.5,
  rank: index + 1,
  created_at: hoursAgo(2),
  direction: 'up',
  authorCount: 40 - index * 5,
}));

/** `NotificationsList`: a section header and three rows, as the screen interleaves them. */
export const SMOKE_NOTIFICATIONS: NotificationListItem[] = [
  { kind: 'header', key: 'header-today', label: 'Today' },
  notification('like', [ANA, LUIS], 1),
  notification('follow', [MEI], 3),
  notification('reply', [OMAR], 5),
];
function notification(type: string, actors: User[], hours: number): NotificationListItem {
  const id = `smoke-notification-${type}`;
  return {
    kind: 'row',
    key: id,
    type,
    entityId: 'smoke-post-trend-1',
    entityType: 'post',
    hasUnread: hours < 2,
    createdAt: hoursAgo(hours),
    actors: actors.map((actor) => ({
      id: actor.id,
      name: actor.name?.displayName,
      username: actor.username,
    })),
    totalActors: actors.length,
    notificationIds: [id],
    leadNotification: { _id: id, type, createdAt: hoursAgo(hours) } as never,
    isGroup: actors.length > 1,
    expandable: false,
  };
}

/** `SuggestedUserCard`: someone to follow, with a bio. */
export const SMOKE_SUGGESTED_USER = {
  id: OMAR.id,
  username: OMAR.username,
  name: { displayName: OMAR.name?.displayName ?? '', first: 'Omar', last: 'Haddad' },
  color: OMAR.color ?? undefined,
  bio: 'Writes about release engineering and phones that crash.',
};

/** `fediverse` settings: the viewer as the session holds it, sharing on. */
export const SMOKE_FEDIVERSE_VIEWER = {
  ...SMOKE_VIEWER,
  fediverseSharing: true,
} as User;

// ---------------------------------------------------------------------------------------------
// The SDK reads batch 3's views make, answered in place.

/**
 * Answers for `oxyServices`, by member path (`users.byUsername`). Every other member is the
 * app's own, so a read nobody answered still shows up (in the smoke test, as a network call).
 */
export const BATCH3_OXY_ANSWERS = {
  users: {
    async byUsername(username: string) {
      if (username === SMOKE_SHOP_CHANNEL.username) return SMOKE_SHOP_CHANNEL;
      throw Object.assign(new Error(`smoke: no such account @${username}`), { status: 404 });
    },
    async getMany(ids: string[]) {
      return PEOPLE.filter((user) => ids.includes(user.id));
    },
  },
};

const PEOPLE = [ANA, LUIS, MEI, OMAR, SARA, SMOKE_SHOP_CHANNEL];

// ---------------------------------------------------------------------------------------------
// The query client.

/** Batch 3's client: every query its views read already answered. */
export function createBatch3SmokeQueryClient(): QueryClient {
  const client = newSmokeQueryClient();

  // The viewer's block and restrict lists (the feed filters its rows by them): none.
  client.setQueryData(viewerQueryKeys.privacyLists(viewer), { blockedIds: [], restrictedIds: [] });

  // c/[username]/shop
  client.setQueryData(viewerQueryKeys.appearanceForUser(viewer, SMOKE_SHOP_CHANNEL.id), null);
  client.setQueryData(
    viewerQueryKeys.commerceStorefront(viewer, SMOKE_SHOP_CHANNEL.id),
    SHOP_STOREFRONT,
  );

  // feeds/view and p/[id]/quotes (the feed's query; native reads SQLite, see the stand-ins)
  client.setQueryData(
    viewerQueryKeys.feed(viewer, SMOKE_TREND_DESCRIPTOR as never, undefined, undefined),
    feedData(TREND_POSTS),
  );
  client.setQueryData(
    viewerQueryKeys.feed(viewer, 'quotes', undefined, { postId: SMOKE_QUOTED_POST_ID }),
    feedData(QUOTE_POSTS),
  );

  // insights (the dashboard's default 30-day period)
  client.setQueryData(viewerQueryKeys.insights(viewer, undefined, 30), {
    stats: SMOKE_RECAP_STREAK,
    engagement: ENGAGEMENT,
    topPosts: SMOKE_RECAP_TOP_POSTS,
  });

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

  // ComposeMentionSummary
  client.setQueryData(publicQueryKeys.profileLinkMentions([SMOKE_MENTION_LINK]), LINK_MENTIONS);

  return client;
}

// ---------------------------------------------------------------------------------------------
// Stand-ins installed while the screen is on.

/**
 * Installs what the screen's views read outside its query client, and returns how to put the app
 * back. Called before the first draw, so no view reads the app's own.
 */
export function installBatch3StandIns(store: Store): () => void {
  const undo: (() => void)[] = [];

  // The people rows name, in the account's data store (the SDK's `User`).
  withStore(store, () => {
    for (const user of PEOPLE) UserEntity.put(user as never);
  });

  // The trends the feed band shows, and no poll while it is up.
  const trends = useTrendsStore.getState();
  useTrendsStore.setState({
    trends: TRENDS,
    hasFetched: true,
    isLoading: false,
    error: null,
    startPolling: () => 0,
    stopPolling: () => undefined,
  });
  undo.push(() =>
    useTrendsStore.setState({
      trends: trends.trends,
      hasFetched: trends.hasFetched,
      isLoading: trends.isLoading,
      error: trends.error,
      startPolling: trends.startPolling,
      stopPolling: trends.stopPolling,
    }),
  );

  // The viewer's starter packs: `starter-packs/index` reads them directly, not through a query.
  const list = starterPacksService.list;
  starterPacksService.list = async () => ({ items: STARTER_PACKS, total: STARTER_PACKS.length });
  undo.push(() => {
    starterPacksService.list = list;
  });

  // An unscoped feed on native reads SQLite, not the query: write the trend feed there, under its
  // own key, already fresh, so the feed shows it and does not ask again.
  if (isDbAvailable()) {
    const feedKey = buildFeedKey(SMOKE_TREND_DESCRIPTOR);
    const lastUpdated = Date.now();
    setFeedItems(
      feedKey,
      TREND_POSTS.map((item) => toFeedItem(item)),
      { hasMore: false, totalCount: TREND_POSTS.length, lastUpdated },
    );
    usePostsStore.setState((state) => ({
      feedUI: { ...state.feedUI, [feedKey]: { isLoading: false, error: null, lastUpdated } },
    }));
  }

  // Telemetry: a smoke screen's impressions and presses are not readers'. Kept on the device.
  const sendInterstitialEvent = feedService.sendInterstitialEvent;
  const sendFeedInteractions = feedService.sendFeedInteractions;
  const sendTrendEvent = trendingService.sendTrendEvent;
  feedService.sendInterstitialEvent = async () => undefined;
  feedService.sendFeedInteractions = async () => ({});
  trendingService.sendTrendEvent = async () => undefined;
  undo.push(() => {
    feedService.sendInterstitialEvent = sendInterstitialEvent;
    feedService.sendFeedInteractions = sendFeedInteractions;
    trendingService.sendTrendEvent = sendTrendEvent;
  });

  return () => {
    for (const step of undo.reverse()) step();
  };
}
