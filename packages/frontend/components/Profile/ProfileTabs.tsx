import type { AvatarIdentitySummary } from '@mention/shared-types';
import { ListSkeleton } from '@/components/loading/ContentSkeleton';
import React, { lazy, memo, Suspense, useMemo } from 'react';
import { type View, Platform } from 'react-native';
import { useRouter } from '@/lib/navigation/router';
import { useQuery } from '@tanstack/react-query';
import { RiLockLine } from '@oxy.so/bloom/icons/RiLockLine';
import { useTranslation } from 'react-i18next';
import { useAuth } from '@oxy.so/services/ui/client';
import { Feed } from '@/components/Feed/index';
// Static on purpose: the feed below renders every row with this same component,
// so it is always already loaded. A `lazy()` here saved nothing and painted the
// tab with no pinned post first, then pushed the whole feed down under it (#1216).
import PinnedPostItem from '@/components/Feed/PostItem';
import { ProfileWriters } from './ProfileWriters';
import MediaGrid from './MediaGrid';
import VideosGrid from './VideosGrid';
import { FeedCard } from '@/components/FeedCard';
import {
  StarterPackCard,
  StarterPackCardSkeleton,
  type StarterPackCardData,
} from '@/components/StarterPackCard';
import { customFeedsService } from '@/services/customFeedsService';
import { ListCard, type ListCardData } from '@/components/ListCard';
import { starterPacksService } from '@/services/starterPacksService';
import { listsService } from '@/services/listsService';
import { jobsService } from '@/services/jobsService';
import OrganizationJobRow from '@/components/Jobs/OrganizationJobRow';
import { useOperatesAccount } from './hooks/useOperatesAccount';
import type { FeedType, MentionJobPosting } from '@mention/shared-types';
import type { ProfileTabsProps } from './types';
import { logger } from '@oxy.so/core/logger';
import { viewerQueryKeys } from '@/lib/viewerQueryKeys';
import { EmptyState } from '@/components/common/EmptyState';
import { useReselectReloadKey } from '@/hooks/useReselectReloadKey';
import { SupervisedFeatureGate } from '@/components/SupervisedFeatureGate';
import { pinnedPostQueryOptions } from './pinnedPostQuery';
import { LazyProfileShop } from '@/components/sharedRouteScreens';
import {
  Embed,
  RawText,
  VStack,
  toElement,
  Button as LButton,
  Text,
  toElement as LtoElement,
  Icon,
} from '@oxy.so/bloom-language';

const ProfileExperience = lazy(() =>
  import('./ProfileExperience').then((module) => ({ default: module.ProfileExperience })),
);

const IS_WEB = Platform.OS === 'web';

interface ProfileTabsRuntimeProps extends ProfileTabsProps {
  /**
   * Native post and grid tabs hand their profile summary to the owning
   * FlashList as its normal header and the tab selector as a separate sticky
   * data row. This removes the parent ScrollView + non-scrolling-list
   * composition without pinning the entire profile summary.
   */
  listHeaderComponent?: React.ReactElement | null;
  listContentHeaderComponent?: React.ReactElement | null;
  listStickyHeaderComponent?: React.ReactElement | null;
  listOwnsScroll?: boolean;
  listContentContainerStyle?: React.ComponentProps<typeof View>['style'];
}

/**
 * Profile tab content switcher
 * Renders appropriate content based on selected tab.
 * Both native and federated profiles use the same Feed component.
 */
export const ProfileTabs = memo(function ProfileTabs({
  tab,
  laneId,
  profileId,
  isPrivate,
  isOwnProfile,
  actorUri,
  listHeaderComponent,
  listContentHeaderComponent,
  listStickyHeaderComponent,
  listOwnsScroll = false,
  listContentContainerStyle,
  onProfileRefresh,
  island,
}: ProfileTabsRuntimeProps) {
  const { t } = useTranslation();
  const { user } = useAuth();

  // Pinned post lives in React Query so pin/unpin can invalidate it
  // (see components/Feed/postMenuActions) and the post re-sorts without a profile remount.
  // Only the posts tab renders the pinned post (see below), so the query is
  // gated to `tab === 'posts'` — otherwise every profile tab fired this fetch.
  // Pin/unpin still invalidates correctly because pinning happens from the
  // posts tab, where this query is enabled.
  // A lane tab is `tab === 'posts'` too, but it shows ONE lane — a pinned post
  // that lives on another lane (or on none) has no business heading it, so the
  // query is gated off there as well.
  const canLoadPinnedPost =
    tab === 'posts' && !laneId && Boolean(profileId) && !(isPrivate && !isOwnProfile);
  const pinnedPostQuery = useQuery({
    ...pinnedPostQueryOptions(user?.id, profileId ?? ''),
    enabled: canLoadPinnedPost,
  });
  const pinnedPost = canLoadPinnedPost ? (pinnedPostQuery.data ?? null) : null;
  // The posts tab drawn natively (ProfileIsland), with its pinned post, when the profile hands one.
  const islandProfile = useMemo(
    () => (island && tab === 'posts' && !laneId ? { ...island, pinned: pinnedPost } : undefined),
    [island, tab, laneId, pinnedPost],
  );
  const refetchPinnedPost = pinnedPostQuery.refetch;
  const refreshProfileSurface = React.useCallback(async () => {
    await Promise.all([onProfileRefresh?.(), ...(canLoadPinnedPost ? [refetchPinnedPost()] : [])]);
  }, [canLoadPinnedPost, onProfileRefresh, refetchPinnedPost]);
  // Reselecting the profile at its top reloads the whole surface: the account,
  // the pinned post and the tab's feed.
  const feedReloadKey = useReselectReloadKey(refreshProfileSurface);

  // Don't render feed content without a valid profile identifier
  if (!profileId && !actorUri) {
    return null;
  }

  // Show private message for restricted profiles
  if (isPrivate && !isOwnProfile) {
    return toElement(
      VStack(
        Icon(RiLockLine).size('3xl').margin('bottom', 'lg').foreground('muted'),
        RawText(t('profile.private.message', { defaultValue: 'This profile is private' }))
          .foreground('foreground')
          .font('18')
          .leading('28px')
          .weight('semibold')
          .textAlign('center')
          .margin('bottom', 'sm'),
        RawText(
          t('profile.private.subtext', {
            defaultValue: 'Follow this account to see their posts',
          }),
        )
          .foreground('muted')
          .font('14')
          .leading('20px')
          .textAlign('center'),
      )
        .padding('all', '3xl')
        .frame({ minHeight: '200' })
        .align('center')
        .justify('center'),
    );
  }

  // Starter Packs tab
  if (tab === 'starter_packs') {
    return (
      <SupervisedFeatureGate>
        <ProfileStarterPacks
          profileId={profileId}
          isOwnProfile={isOwnProfile}
          viewerId={user?.id}
        />
      </SupervisedFeatureGate>
    );
  }

  // Jobs tab (OxyHQ/Mention#952) — organization/project accounts only; see
  // `ORGANIZATION_ONLY_TAB_NAMES` for why reaching this branch already means
  // the account is eligible.
  if (tab === 'shop' && profileId)
    return (
      <LazyProfileShop
        accountId={profileId}
        listContentHeaderComponent={listContentHeaderComponent}
        listStickyHeaderComponent={listStickyHeaderComponent}
      />
    );
  if (tab === 'jobs') {
    return (
      <SupervisedFeatureGate>
        <ProfileJobs
          employerOxyUserId={profileId}
          isOwnProfile={isOwnProfile}
          viewerId={user?.id}
        />
      </SupervisedFeatureGate>
    );
  }

  if (tab === 'experience') {
    return (
      <SupervisedFeatureGate allowSupervised={isOwnProfile && user?.id === profileId}>
        <Suspense fallback={<ListSkeleton />}>
          <ProfileExperience profileId={profileId} isOwnProfile={isOwnProfile} />
        </Suspense>
      </SupervisedFeatureGate>
    );
  }

  // Lists tab
  if (tab === 'lists') {
    return (
      <SupervisedFeatureGate>
        <ProfileLists profileId={profileId} isOwnProfile={isOwnProfile} viewerId={user?.id} />
      </SupervisedFeatureGate>
    );
  }

  // Feeds tab
  if (tab === 'feeds') {
    return (
      <SupervisedFeatureGate>
        <ProfileFeeds profileId={profileId} isOwnProfile={isOwnProfile} viewerId={user?.id} />
      </SupervisedFeatureGate>
    );
  }

  // Writers tab — a channel's masthead. The strip only carries it for a channel
  // that names its writers, so reaching here already means the list exists.
  if (tab === 'writers') {
    return (
      <SupervisedFeatureGate>
        <ProfileWriters channelOxyUserId={profileId} />
      </SupervisedFeatureGate>
    );
  }

  // Media grid
  if (tab === 'media') {
    return (
      <MediaGrid
        userId={profileId}
        isPrivate={isPrivate}
        isOwnProfile={isOwnProfile}
        ownsScroll={listOwnsScroll}
        listHeaderComponent={listHeaderComponent}
        listContentHeaderComponent={listContentHeaderComponent}
        listStickyHeaderComponent={listStickyHeaderComponent}
      />
    );
  }

  // Videos grid
  if (tab === 'videos') {
    return (
      <VideosGrid
        userId={profileId}
        isPrivate={isPrivate}
        isOwnProfile={isOwnProfile}
        ownsScroll={listOwnsScroll}
        listHeaderComponent={listHeaderComponent}
        listContentHeaderComponent={listContentHeaderComponent}
        listStickyHeaderComponent={listStickyHeaderComponent}
      />
    );
  }

  // Unified feed for posts, replies, likes, boosts — works for both native and federated.
  //
  // WEB keeps document virtualization and the existing sticky profile chrome.
  // NATIVE hands profile summary + tabs + pinned post to the Feed's FlashList
  // header, so FlashList is the single vertical scroll owner and its mounted row
  // count remains bounded. The legacy non-scrolling Feed fallback stays only for
  // callers that have not opted into feed ownership.
  const pinnedPostElement =
    tab === 'posts' && pinnedPost ? <PinnedPostItem post={pinnedPost} showPinned /> : null;

  // A lane tab is served by the lane's OWN descriptor (`lane|<id>`), which
  // already knows its publisher — so it goes out as a filter with NO `userId`.
  // Passing the profile id too would route the fetch through
  // `feedService.getUserFeed`, i.e. the author descriptor, and quietly render
  // the whole profile instead of the lane.
  const laneFilters = laneId ? { laneId } : undefined;

  if (listOwnsScroll) {
    return (
      <Feed
        type={tab as FeedType}
        userId={laneId ? undefined : profileId}
        filters={laneFilters}
        hideHeader
        scrollEnabled
        listContentHeaderComponent={listContentHeaderComponent}
        listStickyHeaderComponent={listStickyHeaderComponent}
        listLeadingComponent={pinnedPostElement}
        islandProfile={islandProfile}
        leadingPostId={pinnedPost?.id}
        leadingPending={canLoadPinnedPost && pinnedPostQuery.isPending}
        contentContainerStyle={[listContentContainerStyle, { paddingBottom: 100 }]}
        onRefresh={refreshProfileSurface}
        reloadKey={feedReloadKey}
      />
    );
  }

  return toElement(
    VStack(
      /* The pinned post is the feed's LEADING element, not a sibling above it:
            the two requests race and the loser used to shove the column down
            (#1216). The feed waits for it (`leadingPending`), so both appear
            together.
            bounded-feed: on native this path is reached only by a private
            profile the viewer does not own, and that feed is empty. */ Embed(
        <Feed
          type={tab as FeedType}
          userId={laneId ? undefined : profileId}
          filters={laneFilters}
          hideHeader={true}
          scrollEnabled={IS_WEB ? undefined : false}
          listLeadingComponent={pinnedPostElement}
          leadingPostId={pinnedPost?.id}
          leadingPending={canLoadPinnedPost && pinnedPostQuery.isPending}
          contentContainerStyle={{ paddingBottom: 100 }}
          onRefresh={refreshProfileSurface}
          reloadKey={feedReloadKey}
        />,
      ),
    ),
  );
});

interface ProfileFeedItem {
  id?: string;
  _id?: string;
  title?: string;
  description?: string;
  memberCount?: number;
  topicCount?: number;
  memberOxyUserIds?: string[];
  keywords?: string[];
  memberAvatars?: string[];
  memberProfiles?: AvatarIdentitySummary[];
  owner?: { username: string; displayName?: string; avatar?: string };
  likeCount?: number;
  /** The feed generator's own avatar (only set on feed-generator items). */
  avatar?: string;
  /**
   * The MTN descriptor (`feedgen|<uri>`) for a FEED GENERATOR item — a synced
   * Bluesky feed. When present, the card opens through the feed engine (native
   * posts) instead of the CustomFeed detail screen.
   */
  descriptor?: string;
}

const ProfileFeeds = memo(function ProfileFeeds({
  profileId,
  isOwnProfile,
  viewerId,
}: {
  profileId?: string;
  isOwnProfile: boolean;
  viewerId?: string;
}) {
  const router = useRouter();
  const { t } = useTranslation();

  // React Query (keyed on the profile + ownership) replaces the per-tab
  // useEffect+useState fetch, so revisiting the tab/profile reads cache instead of
  // refetching. Mirrors the pinnedPostQuery above.
  const { data: feeds = [], isPending: loading } = useQuery<ProfileFeedItem[]>({
    queryKey: viewerQueryKeys.profileFeeds(viewerId, profileId, isOwnProfile),
    enabled: Boolean(profileId),
    queryFn: async (): Promise<ProfileFeedItem[]> => {
      const params = isOwnProfile ? { mine: true } : { userId: profileId };
      // Custom feeds (native user curations) AND feed generators (synced Bluesky
      // feeds, keyed on createdBy) both surface on the Feeds tab — a federated
      // profile has only generators, a native profile only custom feeds. Each half
      // fails soft so one outage never blanks the other.
      const [custom, generators] = await Promise.all([
        customFeedsService.list(params).catch(() => {
          logger.warn('Failed to load profile custom feeds');
          return { items: [] };
        }),
        customFeedsService.listGenerators(params).catch(() => {
          logger.warn('Failed to load profile feed generators');
          return { items: [] };
        }),
      ]);
      const generatorItems: ProfileFeedItem[] = (generators.items || []).map((gen) => ({
        id: gen.id,
        descriptor: gen.descriptor,
        title: gen.title,
        description: gen.description,
        avatar: gen.avatar,
        likeCount: gen.likeCount,
        // Only attach a creator byline when the owner resolved to a real handle
        // (the ghost-handle rule — an unresolved owner shows no @handle line).
        owner:
          gen.owner && gen.owner.username
            ? {
                username: gen.owner.username,
                displayName: gen.owner.name?.displayName,
                avatar: gen.owner.avatar ?? undefined,
              }
            : undefined,
      }));
      return [...(custom.items || []), ...generatorItems];
    },
  });

  if (loading) {
    return <ListSkeleton />;
  }

  if (feeds.length === 0) {
    return (
      <EmptyState
        title={t('profile.feeds.empty', { defaultValue: 'No feeds yet' })}
        sticker="profileFeeds"
        containerStyle={{ minHeight: 200 }}
      />
    );
  }

  return toElement(
    VStack(
      Embed(
        feeds.map((feed) => {
          // A feed generator (synced Bluesky feed) opens through the MTN engine via
          // its descriptor; a native custom feed uses FeedCard's default `/feeds/:id`.
          const descriptor = feed.descriptor;
          return (
            <FeedCard
              key={feed.id || feed._id}
              onPress={
                descriptor
                  ? () =>
                      router.push({
                        pathname: '/feeds/view',
                        params: { descriptor, title: feed.title ?? '' },
                      })
                  : undefined
              }
              feed={{
                id: String(feed.id || feed._id),
                displayName: feed.title || 'Untitled',
                description: feed.description,
                avatar: feed.avatar,
                memberCount: feed.memberCount ?? (feed.memberOxyUserIds || []).length,
                topicCount: feed.topicCount ?? (feed.keywords || []).length,
                memberAvatars: feed.memberAvatars || [],
                memberProfiles: feed.memberProfiles,
                creator: feed.owner,
                likeCount: feed.likeCount,
              }}
            />
          );
        }),
      ),
    )
      .padding('all', 'lg')
      .spacing('md'),
  );
});

/**
 * A profile's Jobs tab (OxyHQ/Mention#952) — one organization/project
 * account's own listings, read via
 * `jobsService.getOrganizationJobs(employerOxyUserId)`. The endpoint itself
 * splits visibility by caller authority (published-only for a stranger, every
 * status for an authorized operator — `jobs.controller.ts`), so this
 * component just renders whatever it gets back; it does not re-derive that
 * split client-side.
 */
const ProfileJobs = memo(function ProfileJobs({
  employerOxyUserId,
  isOwnProfile,
  viewerId,
}: {
  employerOxyUserId?: string;
  isOwnProfile: boolean;
  viewerId?: string;
}) {
  const router = useRouter();
  const { t } = useTranslation();

  // `accountKind: 'organization'` is a stand-in, not an assertion about which
  // of the two eligible kinds this profile actually is — `useOperatesAccount`
  // only branches on `=== 'personal'` vs. anything else, and reaching this
  // component at all already means `profileTabsForAccountKind` classified the
  // account as organization or project (see that function, and
  // `ORGANIZATION_ONLY_TAB_NAMES`'s docblock). `ProfileTabsProps` carries no
  // `kind` field to thread the real value through.
  const viewerOperatesAccount = useOperatesAccount({
    accountId: employerOxyUserId,
    accountKind: 'organization',
  });

  const { data: jobs = [], isPending: loading } = useQuery<MentionJobPosting[]>({
    queryKey: viewerQueryKeys.organizationJobs(viewerId, employerOxyUserId ?? ''),
    enabled: Boolean(employerOxyUserId),
    queryFn: async () => {
      try {
        const res = await jobsService.getOrganizationJobs(employerOxyUserId as string);
        return res.jobs;
      } catch {
        logger.warn('Failed to load organization jobs');
        return [];
      }
    },
  });

  if (loading) {
    return <ListSkeleton />;
  }

  return toElement(
    VStack(
      Embed(
        (isOwnProfile || viewerOperatesAccount) &&
          LtoElement(
            LButton(Text(t('profile.jobs.manage', { defaultValue: 'Manage jobs' })))
              .style('subtle')
              .tint('neutral')
              .size('sm')
              .onPress(() => router.push('/jobs/mine'))
              .alignSelf('start'),
          ),
      ),
      Embed(
        jobs.length === 0 ? (
          <EmptyState
            title={t('profile.jobs.empty', { defaultValue: 'No jobs yet' })}
            sticker="profileJobs"
            containerStyle={{ minHeight: 200 }}
          />
        ) : (
          jobs.map((job) => <OrganizationJobRow key={job.id} job={job} />)
        ),
      ),
    )
      .padding('all', 'lg')
      .spacing('md'),
  );
});

const ProfileStarterPacks = memo(function ProfileStarterPacks({
  profileId,
  isOwnProfile,
  viewerId,
}: {
  profileId?: string;
  isOwnProfile: boolean;
  viewerId?: string;
}) {
  const router = useRouter();
  const { t } = useTranslation();

  // React Query (keyed on the profile + ownership) replaces the per-tab
  // useEffect+useState fetch, so revisiting the tab/profile reads cache instead of
  // refetching. Mirrors the pinnedPostQuery above.
  const { data: packs = [], isPending: loading } = useQuery<StarterPackCardData[]>({
    queryKey: viewerQueryKeys.profileStarterPacks(viewerId, profileId, isOwnProfile),
    enabled: Boolean(profileId),
    queryFn: async () => {
      try {
        const params = isOwnProfile ? { mine: true } : { userId: profileId };
        const res = await starterPacksService.list(params);
        return (res.items || []).map((pack) => {
          const memberIds = (pack.memberOxyUserIds || []) as string[];
          return {
            id: String(pack._id || pack.id),
            name: (pack.name as string) || 'Untitled Pack',
            description: pack.description as string | undefined,
            creator: pack.creator as StarterPackCardData['creator'],
            memberCount: memberIds.length,
            useCount: (pack.useCount as number) || 0,
            memberAvatars: pack.memberAvatars || [],
            memberProfiles: pack.memberProfiles,
            totalMembers: memberIds.length,
          };
        });
      } catch {
        logger.warn('Failed to load profile starter packs');
        return [];
      }
    },
  });

  if (loading) {
    return toElement(
      VStack(Embed(Array.from({ length: 3 }).map((_, i) => <StarterPackCardSkeleton key={i} />)))
        .padding('all', 'lg')
        .spacing('md'),
    );
  }

  if (packs.length === 0) {
    return (
      <EmptyState
        title={t('profile.starterPacks.empty', { defaultValue: 'No starter packs yet' })}
        sticker="profileStarterPacks"
        containerStyle={{ minHeight: 200 }}
      />
    );
  }

  return toElement(
    VStack(
      Embed(
        packs.map((pack) => (
          <StarterPackCard
            key={pack.id}
            pack={pack}
            onPress={() => router.push(`/starter-packs/${pack.id}`)}
          />
        )),
      ),
    )
      .padding('all', 'lg')
      .spacing('md'),
  );
});

const ProfileLists = memo(function ProfileLists({
  profileId,
  isOwnProfile,
  viewerId,
}: {
  profileId?: string;
  isOwnProfile: boolean;
  viewerId?: string;
}) {
  const router = useRouter();
  const { t } = useTranslation();

  // React Query (keyed on the profile + ownership) replaces the per-tab
  // useEffect+useState fetch, so revisiting the tab/profile reads cache instead of
  // refetching. Mirrors the pinnedPostQuery above.
  const { data: lists = [], isPending: loading } = useQuery<ListCardData[]>({
    queryKey: viewerQueryKeys.profileLists(viewerId, profileId, isOwnProfile),
    enabled: Boolean(profileId),
    queryFn: async () => {
      try {
        const params = isOwnProfile ? { mine: true } : { userId: profileId };
        const res = await listsService.list(params);
        return (res.items || []).map((l: Record<string, unknown>) => {
          const listId = String(l._id || l.id);
          const owner = (l.owner || l.createdBy || l.creator) as Record<string, string> | undefined;
          return {
            id: listId,
            uri: (l.uri as string) || `list:${listId}`,
            name: (l.title as string) || 'Untitled List',
            description: l.description as string | undefined,
            creator: owner
              ? {
                  username: owner.username || '',
                  displayName: owner.displayName,
                  avatar: owner.avatar,
                }
              : undefined,
            purpose: l.purpose === 'modlist' ? 'modlist' : 'curatelist',
            itemCount: ((l.memberOxyUserIds || []) as string[]).length,
          };
        });
      } catch {
        logger.warn('Failed to load profile lists');
        return [];
      }
    },
  });

  if (loading) {
    return <ListSkeleton />;
  }

  if (lists.length === 0) {
    return (
      <EmptyState
        title={t('profile.lists.empty', { defaultValue: 'No lists yet' })}
        sticker="profileLists"
        containerStyle={{ minHeight: 200 }}
      />
    );
  }

  return toElement(
    VStack(
      Embed(
        lists.map((list) => (
          <ListCard key={list.id} list={list} onPress={() => router.push(`/lists/${list.id}`)} />
        )),
      ),
    )
      .padding('all', 'lg')
      .spacing('md'),
  );
});
