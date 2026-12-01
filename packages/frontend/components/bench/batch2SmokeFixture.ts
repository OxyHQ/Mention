/**
 * The sample data the batch 2 smoke screen (`Batch2SmokeEntry`) draws its 32 `.bloom` views with.
 * It builds on batch 1's (`batch1SmokeFixture`): the same stand-in viewer and React Query client,
 * with batch 2's reads added, so nothing the screen draws reads the network.
 *
 * - React Query: the viewer's server drafts, a community's moderators and the operated-accounts
 *   list, the replies feed under VideoReplies and the block lists it filters on, and each
 *   stand-in profile's appearance.
 * - Bloom data: the stand-in viewers' own Oxy profiles, answered by the screen's own store
 *   (`seedSmokeStore`), so `useProfileData` never asks Oxy.
 * - The app's local stores: device drafts (AsyncStorage, under the stand-in viewer's key), the
 *   posts cache VideoReplies reads its post from, and the viewer's own appearance (pinned media).
 *
 * The posts come from `__fixtures__/scheduledPost`, the shape the composer's own tests use.
 *
 * Smoke only (`EXPO_PUBLIC_SMOKE=batch2`); never merged.
 */
import AsyncStorage from '@react-native-async-storage/async-storage';
import type { QueryClient } from '@tanstack/react-query';
import { type Store, withStore } from '@oxy.so/bloom-data';
import type { AccountNode, OxyServices, User } from '@oxy.so/core';
import { storeUsers } from '@oxy.so/services/ui/client';
import {
  type HydratedPost,
  type MentionJobPosting,
  type PostContent,
  type PostUser,
  PostVisibility,
} from '@mention/shared-types';
import type { JobSearchResult } from '@mention/shared-types/job';
import { scheduledPostFixture } from '@/__fixtures__/scheduledPost';
import { WEB_BASE_URL } from '@/config';
import { getDraftsStorageKey, type Draft } from '@/hooks/useDrafts';
import type { ProfileData } from '@/hooks/useProfileData';
import { actorWriter } from '@/lib/actorCache';
import { precacheActorsFromPosts } from '@/lib/precacheActorsFromPosts';
import { publicQueryKeys, viewerQueryKeys } from '@/lib/viewerQueryKeys';
import type { FeedQueryData } from '@/stores/feedQueryCache';
import { type UserAppearance, useAppearanceStore } from '@/stores/appearanceStore';
import { usePostsStore } from '@/stores/postsStore';
import { mergeFeedPageContent, type FeedFilters } from '@/utils/feedUtils';
import type { PostLanguageOption } from '@/utils/postLanguages';
import { SMOKE_VIEWER, createSmokeQueryClient, smokeDraft } from './batch1SmokeFixture';
import { userByUsername } from './smokeRuntimeHandle';

export { SMOKE_VIEWER };

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

/** Relative times are relative to when the screen opens: a list says "1 minute ago" from there. */
const opened = () => Date.now();

function postUser(id: string, username: string, displayName: string): PostUser {
  return { id, username, name: { displayName } };
}

const VIEWER_AUTHOR = postUser(SMOKE_VIEWER.id, 'smoke', 'Smoke Tester');
const ANA = postUser('smoke-ana', 'ana', 'Ana Ruiz');
const LUIS = postUser('smoke-luis', 'luis', 'Luis Pérez');
const MEI = postUser('smoke-mei', 'mei', 'Mei Chen');
/** A channel the viewer operates: its queued posts say whose queue they are in. */
const CHANNEL = postUser('smoke-channel-news', 'smokenews', 'Smoke News');

// ---------------------------------------------------------------------------------------------
// The stand-in viewers' own profiles.

/**
 * A second stand-in viewer, drawn only by useOxyIdentityRows' second variant: its profile has
 * three links where `SMOKE_VIEWER`'s has one, so `settings.editProfile.linksCount` draws both
 * plural forms.
 */
export const SMOKE_VIEWER_THREE_LINKS = {
  id: 'smoke-viewer-3',
  username: 'smoke3',
  name: { displayName: 'Smoke Tester Three' },
  kind: 'organization',
} as unknown as User;

function profile(viewer: User, links: string[]): User {
  return {
    ...viewer,
    bio: 'Draws every batch 2 view for the smoke test.',
    primaryLocation: 'Barcelona',
    links,
    createdAt: '2024-03-15T09:00:00.000Z',
    color: '#7c3aed',
  } as unknown as User;
}

const PROFILES: readonly User[] = [
  profile(SMOKE_VIEWER, ['https://example.social/smoke']),
  profile(SMOKE_VIEWER_THREE_LINKS, [
    'https://example.social/smoke3',
    'https://smoke3.example.com',
    'https://code.example.com/smoke3',
  ]),
];

/** Answers the profile read from `PROFILES`, never from Oxy. */
const PROFILE_READER = {
  users: {
    byUsername: async (username: string) => {
      const found = PROFILES.find((entry) => entry.username === username);
      if (!found) throw new Error(`smoke: no profile for @${username}`);
      return found;
    },
  },
} as unknown as OxyServices;

/**
 * The screen's own Bloom data store: the stand-in viewers' profiles held, and the read that
 * `useUserByUsername` makes for each answered from `PROFILES` (fresh for five minutes, the SDK's
 * own rule, so a mount does not read Oxy). The record is put first, so a paused read (a device
 * offline) still finds it.
 */
export function seedSmokeStore(store: Store): void {
  withStore(store, () => {
    storeUsers(PROFILES as never);
    for (const entry of PROFILES) void userByUsername.fetch(PROFILE_READER, entry.username ?? '');
  });
}

const APPEARANCE = (user: User): UserAppearance => ({
  oxyUserId: user.id,
  postsCount: 128,
  appearance: {} as UserAppearance['appearance'],
  privacy: { profileVisibility: 'public' },
});

// ---------------------------------------------------------------------------------------------
// Posts.

function post(
  id: string,
  options: {
    content?: PostContent;
    user?: PostUser;
    scheduledFor?: Date | null;
    status?: 'draft' | 'scheduled';
    updatedAt?: number;
  } = {},
): HydratedPost {
  const base = scheduledPostFixture({
    id,
    content: options.content,
    scheduledFor: options.scheduledFor ?? null,
  });
  const updated = new Date(options.updatedAt ?? opened()).toISOString();
  return {
    ...base,
    user: options.user ?? VIEWER_AUTHOR,
    metadata: {
      ...base.metadata,
      status: options.status ?? base.metadata.status,
      createdAt: updated,
      updatedAt: updated,
    },
  };
}

function images(count: number): NonNullable<PostContent['media']> {
  return Array.from({ length: count }, (_, index) => ({
    id: `smoke-media-${count}-${index}`,
    type: 'image' as const,
    url: `https://cdn.example.test/smoke-${count}-${index}.jpg`,
  }));
}

/** Written in English and Spanish, with a machine French: "also in Español". */
const MULTILINGUAL: PostContent = {
  text: 'Release notes for 4.2',
  textLang: 'en',
  variants: [
    { source: 'author', tag: 'en', text: 'Release notes for 4.2' },
    { source: 'author', tag: 'es', text: 'Notas de la versión 4.2' },
    { source: 'machine', tag: 'fr', text: 'Notes de version 4.2' },
  ],
};

// ---------------------------------------------------------------------------------------------
// DraftsList: server drafts carry the relative times (minutes, hours, days, each at 1 and 3) and
// the media counts; device drafts carry the thread counts (2 and 3 posts: a thread is at least
// two) and the device-only rows. `compose.draftWithThread` has no count-1 form to reach.

function serverDrafts(): HydratedPost[] {
  const now = opened();
  return [
    post('smoke-server-draft-1m', {
      status: 'draft',
      content: { text: '', media: images(1) },
      updatedAt: now - 90 * 1000,
    }),
    post('smoke-server-draft-3m', {
      status: 'draft',
      content: { text: '', media: images(3) },
      updatedAt: now - 3.5 * MINUTE,
    }),
    post('smoke-server-draft-1h', {
      status: 'draft',
      content: MULTILINGUAL,
      updatedAt: now - 1.5 * HOUR,
    }),
    post('smoke-server-draft-3h', {
      status: 'draft',
      user: CHANNEL,
      content: { text: 'Queued by an automation for the channel' },
      updatedAt: now - 3.5 * HOUR,
    }),
    post('smoke-server-draft-1d', {
      status: 'draft',
      content: { text: 'A draft from yesterday' },
      updatedAt: now - 1.5 * DAY,
    }),
    post('smoke-server-draft-3d', {
      status: 'draft',
      content: { text: 'A draft from three days ago' },
      updatedAt: now - 3.5 * DAY,
    }),
  ];
}

/** The device draft the composer has open: its row draws the "current" chip. */
export const SMOKE_CURRENT_DRAFT_ID = 'smoke-device-draft-thread-2';

function deviceDrafts(): Draft[] {
  const now = opened();
  const blank = (id: string, ago: number, remaining = 0): Draft => ({
    ...smokeDraft(remaining),
    id,
    postContent: '',
    createdAt: now - ago,
    updatedAt: now - ago,
  });
  return [
    blank(SMOKE_CURRENT_DRAFT_ID, 20 * 1000, 1),
    blank('smoke-device-draft-thread-3', 2 * HOUR, 2),
    { ...blank('smoke-device-draft-media-1', 5 * DAY), mediaIds: [{ id: 'm1', type: 'image' }] },
    {
      ...blank('smoke-device-draft-media-3', 10 * DAY),
      mediaIds: [
        { id: 'm1', type: 'image' },
        { id: 'm2', type: 'image' },
        { id: 'm3', type: 'video' },
      ],
    },
  ];
}

/**
 * Writes the device drafts where `useDrafts` reads them: AsyncStorage, under the stand-in
 * viewer's key (an account no one signs in as). The drafts list draws once this resolves.
 */
export function seedDeviceDrafts(): Promise<void> {
  return AsyncStorage.setItem(getDraftsStorageKey(SMOKE_VIEWER.id), JSON.stringify(deviceDrafts()));
}

// ---------------------------------------------------------------------------------------------
// ScheduledPostsList and the two previews.

export function smokeScheduledPosts(): HydratedPost[] {
  const now = opened();
  return [
    post('smoke-scheduled-text', {
      status: 'scheduled',
      content: { text: 'Launch thread for Tuesday' },
      scheduledFor: new Date(now + 2 * DAY),
    }),
    post('smoke-scheduled-media-1', {
      status: 'scheduled',
      content: { text: '', media: images(1) },
      scheduledFor: new Date(now + 3 * HOUR),
    }),
    post('smoke-scheduled-media-3', {
      status: 'scheduled',
      content: { text: '', media: images(3) },
      scheduledFor: new Date(now + 5 * DAY),
    }),
    post('smoke-scheduled-channel', {
      status: 'scheduled',
      user: CHANNEL,
      content: { text: 'The channel’s morning briefing' },
      scheduledFor: new Date(now + 20 * HOUR),
    }),
    post('smoke-scheduled-past-due', {
      status: 'scheduled',
      content: { text: 'Its time has passed' },
      scheduledFor: new Date(now - 2 * MINUTE),
    }),
  ];
}

export function smokeScheduledPreview(pastDue: boolean): HydratedPost {
  const now = opened();
  return post(pastDue ? 'smoke-preview-past-due' : 'smoke-preview-scheduled', {
    status: 'scheduled',
    content: { text: 'How the scheduled post will look', media: images(1) },
    scheduledFor: new Date(pastDue ? now - 5 * MINUTE : now + 26 * HOUR),
  });
}

export function smokeServerDraftPreview(): HydratedPost {
  return post('smoke-preview-server-draft', { status: 'draft', content: MULTILINGUAL });
}

export function smokeQuotedPost(): HydratedPost {
  return post('smoke-quoted', {
    user: ANA,
    content: { text: 'The post being quoted, with enough text to wrap onto a second line.' },
  });
}

// ---------------------------------------------------------------------------------------------
// VideoReplies: a video post and three replies, in the posts cache and the replies feed.

export const SMOKE_VIDEO_POST_ID = 'smoke-video-post';

const VIDEO_POST: HydratedPost = {
  ...post(SMOKE_VIDEO_POST_ID, {
    user: ANA,
    content: {
      text: 'A short video',
      media: [{ id: 'smoke-video', type: 'video', url: 'https://cdn.example.test/smoke.mp4' }],
    },
  }),
  metadata: {
    visibility: PostVisibility.PUBLIC,
    createdAt: '2026-11-30T10:00:00.000Z',
    updatedAt: '2026-11-30T10:00:00.000Z',
  },
  engagement: { likes: 40, downvotes: 0, reposts: 2, replies: 3 },
};

function reply(id: string, user: PostUser, text: string): HydratedPost {
  return {
    ...post(id, { user, content: { text } }),
    parentPostId: SMOKE_VIDEO_POST_ID,
    metadata: {
      visibility: PostVisibility.PUBLIC,
      createdAt: '2026-11-30T11:00:00.000Z',
      updatedAt: '2026-11-30T11:00:00.000Z',
    },
  } as HydratedPost;
}

const REPLIES = [
  reply('smoke-reply-1', LUIS, 'First reply to the video'),
  reply('smoke-reply-2', MEI, 'Second reply'),
  reply('smoke-reply-3', VIEWER_AUTHOR, 'A reply of my own'),
];

/** The filters VideoReplies gives its replies feed. */
const REPLIES_FILTERS: FeedFilters = {
  postId: SMOKE_VIDEO_POST_ID,
  parentPostId: SMOKE_VIDEO_POST_ID,
};

/**
 * The posts and their authors where a feed read would have left them: the shared posts cache
 * (VideoReplies reads its post there) and the actor cache of `store` (the rows' bylines).
 */
export function seedPostsCache(store: Store): void {
  const posts = [VIDEO_POST, ...REPLIES];
  usePostsStore.getState().cachePosts(posts);
  withStore(store, () => precacheActorsFromPosts(posts, actorWriter()));
}

// ---------------------------------------------------------------------------------------------
// Jobs.

const NOW_ISO = () => new Date(opened()).toISOString();

export function smokeJobResult(firstParty: boolean): JobSearchResult {
  const url = firstParty
    ? `${WEB_BASE_URL}/jobs/smoke-platform-engineer`
    : 'https://boards.example.com/jobs/widget-engineer';
  return {
    id: firstParty ? 'smoke-job-first-party' : 'smoke-job-external',
    documentId: 'smoke-doc',
    canonicalUrl: url,
    title: firstParty ? 'Platform Engineer' : 'Widget Engineer',
    employer: { name: firstParty ? 'Smoke News' : 'Acme Corp' },
    locations: [{ raw: 'Berlin, Germany' }],
    applicantLocationRequirements: [],
    employmentTypes: firstParty ? ['full_time'] : ['contract', 'part_time'],
    workplaceType: firstParty ? 'hybrid' : 'remote',
    salary: firstParty
      ? { min: 80000, max: 100000, currency: 'EUR', interval: 'year' }
      : { min: 45, currency: 'USD', interval: 'hour' },
    snippet: 'Build and run the systems behind a fast-growing product, with a small team.',
    skills: [],
    publishedAt: new Date(opened() - 3 * DAY).toISOString(),
    firstSeenAt: NOW_ISO(),
    lastSeenAt: NOW_ISO(),
    status: 'active',
    source: {
      type: firstParty ? 'first_party' : 'web',
      domain: firstParty ? new URL(WEB_BASE_URL).host : 'boards.example.com',
      canonicalUrl: url,
      documentId: 'smoke-doc',
      firstSeenAt: NOW_ISO(),
      lastSeenAt: NOW_ISO(),
      status: 'active',
    },
    otherSources: [],
    evidence: {},
    score: 1,
  } as JobSearchResult;
}

export function smokeJobPosting(published: boolean): MentionJobPosting {
  return {
    id: published ? 'smoke-posting-published' : 'smoke-posting-draft',
    employerOxyUserId: SMOKE_VIEWER.id,
    authorOxyUserId: SMOKE_VIEWER.id,
    title: published ? 'Community Moderator' : 'Video Editor',
    description: 'Moderate and grow the community.',
    location: { placeId: '2950159', countryCode: 'DE', region: 'Berlin', city: 'Berlin' },
    workplaceType: published ? 'hybrid' : 'onsite',
    employmentType: published ? 'part_time' : 'contract',
    salary: published
      ? { min: 30000, max: 42000, currency: 'EUR', interval: 'year' }
      : { max: 60, currency: 'EUR', interval: 'hour' },
    skills: [],
    applicationMode: 'external',
    externalApplyUrl: 'https://example.com/apply',
    status: published ? 'published' : 'draft',
    slug: 'community-moderator-ab12',
    canonicalUrl: `${WEB_BASE_URL}/jobs/community-moderator-ab12`,
    applicationCount: 0,
    claritySyncStatus: 'synced',
    ...(published ? { publishedAt: new Date(opened() - 2 * DAY).toISOString() } : {}),
    createdAt: new Date(opened() - 6 * HOUR).toISOString(),
    updatedAt: NOW_ISO(),
  } as MentionJobPosting;
}

// ---------------------------------------------------------------------------------------------
// The rest of the props.

export const SMOKE_COMMUNITY_ID = 'smoke-community';
export const SMOKE_COMMUNITY_USERNAME = 'smokecommunity';

export const SMOKE_INVITER = ANA;

export const SMOKE_CONNECTIONS_PROFILE = {
  id: ANA.id,
  username: 'ana',
  name: { displayName: 'Ana Ruiz' },
  design: { displayName: 'Ana Ruiz' },
} as ProfileData;

export const SMOKE_LANGUAGE_OPTIONS: PostLanguageOption[] = [
  { tag: 'en', source: 'author' },
  { tag: 'es', source: 'author' },
  { tag: 'fr', source: 'machine' },
];

/** Mention Plus monthly, as an approved offer prices it. */
export const SMOKE_PLUS_PRICE = {
  currency: 'USD',
  amountMinorUnits: 499,
  interval: 'month',
  trial: 'none',
  taxTreatment: 'inclusive',
  merchantTotal: 'final',
} as const;

const MODERATORS = [ANA, LUIS, MEI].map(
  (moderator) => ({ ...moderator, kind: 'personal' }) as unknown as User,
);

/** The viewer is an active member of the community, so CommunityPanel offers its settings. */
const OPERATED: AccountNode[] = [
  {
    accountId: SMOKE_COMMUNITY_ID,
    kind: 'community',
    parentAccountId: null,
    account: { id: SMOKE_COMMUNITY_ID },
    relationship: 'member',
    callerMembership: {
      memberUserId: SMOKE_VIEWER.id,
      status: 'active',
      permissions: ['account:act_as'],
    },
  } as unknown as AccountNode,
];

/** Pinned media on the viewer's own settings: PinnedMediaSection draws the podcast card. */
function seedAppearance(): void {
  useAppearanceStore.setState({
    mySettings: {
      ...APPEARANCE(SMOKE_VIEWER),
      profileMedia: {
        type: 'podcast',
        syraPodcastId: 'smoke-podcast',
        title: 'The Smoke Test Hour',
        author: 'Smoke News',
        showUrl: 'https://syra.fm/podcasts/smoke',
      },
    },
  });
}

/**
 * Batch 1's client (`createSmokeQueryClient`), with every query batch 2's views read added.
 * Also seeds the viewer's own appearance, which lives in a store of its own.
 */
export function createBatch2QueryClient(): QueryClient {
  const client = createSmokeQueryClient();
  const viewer = SMOKE_VIEWER.id;

  for (const entry of PROFILES) {
    client.setQueryData(viewerQueryKeys.appearanceForUser(entry.id, entry.id), APPEARANCE(entry));
  }

  client.setQueryData(viewerQueryKeys.serverDrafts(viewer), serverDrafts());
  client.setQueryData(publicQueryKeys.communityModerators(SMOKE_COMMUNITY_ID), MODERATORS);
  client.setQueryData(viewerQueryKeys.operatedAccounts(viewer), OPERATED);
  // The feed (VideoReplies) filters on the viewer's block and restrict lists.
  client.setQueryData(viewerQueryKeys.privacyLists(viewer), { blockedIds: [], restrictedIds: [] });

  const page = mergeFeedPageContent(undefined, { items: REPLIES });
  client.setQueryData<FeedQueryData>(
    viewerQueryKeys.feed(viewer, 'replies', undefined, REPLIES_FILTERS),
    { pages: [{ ...page, hasMore: false, pending: false }], pageParams: [undefined] },
  );

  seedAppearance();
  return client;
}
