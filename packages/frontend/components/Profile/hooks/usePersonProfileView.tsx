import { BLOOM_ISLAND_FEED } from '@/config';
import { useCommerceStorefront } from '@/hooks/useCommerceStorefront';
import { Button } from '@oxy.so/bloom/button';
import { useCommunitiesPreview } from '@/hooks/useCommunitiesPreview';
import { useOpenInAllo } from '@/hooks/useOpenInAllo';
import { alloDirectMessageLinks } from '@oxy.so/allo-sdk/links';
import type React from 'react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Platform, Text, View } from 'react-native';
import type { Href } from '@/lib/navigation/router';
import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { useAuth, useFollow } from '@oxy.so/services/ui/client';
import { FollowButton as OxyFollowButton } from '@/components/FollowButton';
import type { FeedType } from '@mention/shared-types';
import { Badge } from '@oxy.so/bloom/badge';

import { RiGroupLine } from '@oxy.so/bloom/icons/RiGroupLine';
import { RiFlowerLine } from '@oxy.so/bloom/icons/RiFlowerLine';
import { RiLockLine } from '@oxy.so/bloom/icons/RiLockLine';
import { isMentionCommunity } from '@mention/shared-types/profileUrls';
import { CommunityPanel } from '@/components/Community/CommunityPanel';
import { RiExternalLinkLine } from '@oxy.so/bloom/icons/RiExternalLinkLine';
import { RiSendPlaneFill } from '@oxy.so/bloom/icons/RiSendPlaneFill';
import { RiMoreFill } from '@oxy.so/bloom/icons/RiMoreFill';
import { RiNotification3Fill } from '@oxy.so/bloom/icons/RiNotification3Fill';
import { RiNotification3Line } from '@oxy.so/bloom/icons/RiNotification3Line';
import { RiSparklingLine } from '@oxy.so/bloom/icons/RiSparklingLine';
import { RiUpload2Line } from '@oxy.so/bloom/icons/RiUpload2Line';

import { useAskGemie } from '@gemies/sdk/ask';
import { usePostsStore } from '@/stores/postsStore';
import { lanesService } from '@/services/lanesService';
import { viewerQueryKeys } from '@/lib/viewerQueryKeys';
import { openExternalLink } from '@/utils/openExternalLink';
import { shareLink } from '@/utils/shareLink';
import { webUrl } from '@/utils/webUrl';
import { SEO } from '@/components/SEO';
import { useProfileSEOPolicy } from '@/hooks/useProfileSEOPolicy';
import { WEB_BASE_URL } from '@/config';
import { showFediverseInfo } from '@/components/Fediverse/FediverseInfoDialog';
import { showTrustInfo } from '@/components/Trust/TrustInfoDialog';
import { trustLevelOf } from '@/utils/trustLevel';
import { SuggestedUsers } from '@/components/suggestions/SuggestedUsers';
import UserName from '@/components/UserName';

import { profileTabsOffset } from '../ProfilePageHeader';
import { AccountCategoryLine } from '../AccountCategoryLine';
import { PrivateBadge } from '../PrivateBadge';
import { ProfileMovedNotice } from '../ProfileMovedNotice';
import { ProfileContent } from '../ProfileContent';
import { ProfileHeader } from '../ProfileHeader';
import { profileBasePath, profileRouteFamily } from '../profileRoute';
import { galleryProfilePermalink } from '@/utils/gallerySharePermalink';
import {
  buildProfileTabDescriptors,
  followVerbForAccountKind,
  profileTabIndex,
  profileTabsForAccountKind,
  type LaneTabInput,
  type ProfileTabDescriptor,
  type ProfileTabsProps,
} from '../types';
import { isProfilePrivate, viewerOwnsProfile } from '../profileViewer';
import { profileTabHref } from '../profileTabRoute';
import {
  useProfileAccount,
  useProfileCanonicalHref,
  type ProfileAccount,
} from './useProfileAccount';
import { useProfileChrome, type ProfileChrome } from './useProfileChrome';
import { ProfileMoreMenu } from '../ProfileMoreMenu';
import { useOperatesAccount } from './useOperatesAccount';
import { useJustFollowed } from './useJustFollowed';
import { useSubscription } from './useSubscription';
import { schemaOrgEntityType } from '@/lib/profileSchemaOrg';

import {
  Badge as LBadge,
  Button as LButton,
  Embed,
  Group,
  HStack,
  Icon,
  RawText,
  VStack,
  toElement,
  defineModifier,
} from '@oxy.so/bloom-language';
import { useRouter } from '@/lib/navigation/router';
import { useMutualFollowers } from '@/hooks/useMutualFollowers';
import { displayNameOrHandle } from '@/utils/displayName';
import { formatCompactNumber } from '@/utils/formatNumber';
import { requestSettings } from '@/components/settings/settingsRoutes';
import { notifyFeedRankingChanged } from '@/stores/feedRankingInvalidation';
import { usePoke } from './usePoke';
import type { FeedIslandIntent } from '@/components/Feed/island/feedIslandData';
import {
  feedIslandAvatar,
  profileIslandBio,
  type ProfileIslandStat,
  type ProfileIslandSummary,
} from '../island/profileIslandData';

/** The posts tab drawn by the ProfileIsland Compose island (Bloom ADR 0003), natively only. */
const ISLAND_FEED = Platform.OS !== 'web' && BLOOM_ISLAND_FEED;

/** The profile title's spacing, and the room under its handle line. */
const PROFILE_NAME = defineModifier((v) => v.margin('top', '10').margin('bottom', 'xs'));
const PROFILE_HANDLE = defineModifier((v) => v.margin('bottom', 'md'));

/** Feed types cleared from the local store when a profile turns out to be private. */
const FEED_TYPES: FeedType[] = ['posts', 'replies', 'media', 'likes', 'reposts', 'mentions'];

export interface PersonProfileViewOptions {
  /**
   * Whether this profile page is what the reader is actually looking at.
   *
   * `false` on web while one of the profile's NON-tab siblings is showing —
   * `/followers`, `/about` and the four others are children of the same layout
   * that owns the chrome, so this hook keeps being called there and must do
   * nothing when it is. See the mask in the body for how, and why it is one
   * line rather than an `enabled` flag threaded through six hooks.
   */
  active?: boolean;
  /**
   * The descriptor key currently selected — `posts`, `replies`, `lane:<id>`, …
   *
   * Passed IN rather than held here, because the two platforms answer it from
   * different places: on web the route does (the strip lives in the layout and
   * every tab is its own URL), on native the screen's own state does. Deriving
   * it here would mean picking one of those and breaking the other.
   */
  activeKey: string;
  /**
   * Go to another tab. Called only when the target differs from
   * {@link PersonProfileViewOptions.activeKey} — re-selecting the active tab
   * scrolls to the top of its content instead, which is handled here so both
   * platforms behave the same way.
   *
   * The `href` is supplied rather than rebuilt by the caller: the handle it is
   * built from is resolved HERE, and a caller that had to wait for it could not
   * define this callback without a circular dependency on its own result.
   */
  onSelectTab: (descriptor: ProfileTabDescriptor, href: Href) => void;
  /**
   * The handle whose profile this is.
   *
   * Passed in, never read from the URL here. The `[username]` routes get it from
   * `useRoutedProfileUsername()`; the `/you` tab gets it from the session. Those
   * are the same kind of answer to this hook, which is why neither is a special
   * case.
   */
  username: string;
}

export interface PersonProfileView extends ProfileAccount {
  /**
   * Where this reader belongs instead, or `null` when already canonical — and
   * always `null` while `active` is false, so a masked chrome never redirects.
   */
  canonicalHref: Href | null;
  isOwnProfile: boolean;
  isPrivate: boolean;
  /**
   * The account's colour, kept while `active` masks the rest. The `[username]`
   * segment's pages (followers, About, …) are all this account's, so the chrome
   * that frames them themes by it even when it draws nothing itself.
   */
  accountColor: string | undefined;
  /** Account data for sibling-route chrome, even while profile tabs are inactive. */
  accountProfile: ProfileAccount['profileData'];
  /** The banner band's image, if the account has set one. */
  bannerUri?: string;
  /** The strip's contents, lanes spliced in after `posts`. */
  tabDescriptors: ProfileTabDescriptor[];
  /** The selected tab, or the first one while a lane key is still resolving. */
  activeDescriptor: ProfileTabDescriptor | undefined;
  chrome: ProfileChrome;
  headerActions: React.ReactNode;
  summary: React.ReactElement | null;
  seo: React.ReactElement | null;
  tabs: ProfileTabsProps;
  /** Select a tab by descriptor key: navigates, or scrolls if already there. */
  selectTab: (key: string) => void;
}

/**
 * Everything ONE PERSON's profile page is, apart from where its pieces are
 * rendered.
 *
 * It exists because those pieces stopped being rendered in one place. On web the
 * chrome — banner, identity summary, action cluster, tab strip — belongs to the
 * `[username]` LAYOUT so that switching tabs cannot unmount it, while the tab's
 * content is a routed screen; on native the whole page is still one screen (see
 * `ProfileChromeFrame.tsx` for why the two differ). Both need the same account
 * lookup, the same lane query, the same strip, the same summary and the same
 * scroll chrome, and every value here is tuned against the others — a second
 * copy would be correct for exactly as long as nobody touched either.
 *
 * This serves more than people: only a Mention channel routes to `/c/<handle>`,
 * so an ORGANIZATION, PROJECT or BOT renders through here at `/@<handle>` too, and
 * so does every remote account — a remote COMMUNITY, with its own label and its
 * followers counted as members, and a remote CHANNEL (a PeerTube channel).
 */

export function usePersonProfileView({
  active = true,
  activeKey,
  onSelectTab,
  username: routedUsername,
}: PersonProfileViewOptions): PersonProfileView {
  const account = useProfileAccount(routedUsername);
  const refreshAccount = account.refresh;
  const { handle, isFederated } = account;
  const routedCanonicalHref = useProfileCanonicalHref({ routedFamily: 'person', account });
  const { user: currentUser, canUsePrivateApi } = useAuth();
  const communitiesPreview = useCommunitiesPreview();
  const { t } = useTranslation();
  const { ask: askAlia } = useAskGemie();

  /**
   * The whole of "do nothing while a non-tab sibling is showing", in one place.
   *
   * Every piece of work below is already gated on a resolved account: the lane
   * query is `enabled` on the id, `useFollow`/`useSubscription`/
   * `useOperatesAccount` each skip without one, `useProfileScroll`'s pager
   * returns before touching the store when `profileId` is undefined, and every
   * rendered slot is `profileData ? … : null`. Withholding the account is
   * therefore the same statement as an `enabled: active` on each of them, made
   * once — and it cannot drift the way six separate flags would, nor leave the
   * profile's document-scroll pager quietly paging a feed nobody is looking at
   * while the reader scrolls a followers list.
   *
   * `useProfileData` inside `useProfileAccount` still runs, deliberately: the
   * sibling screens make the same cached read themselves (`connections.tsx`,
   * `AccountInfoScreen`), so it is a cache hit rather than a second fetch, and
   * masking it would only delay the chrome on the way back.
   */
  const profileData = active ? account.profileData : null;
  const loading = active ? account.loading : false;
  const notFound = active ? account.notFound : false;
  const canonicalHref = active ? routedCanonicalHref : null;

  // The publisher's lanes that HAVE a tab. Public and reader-agnostic, so a
  // signed-out visitor sees the same strip; keyed by viewer anyway, like every
  // other private read, so an account switch drops it with the namespace.
  const { data: laneTabsData, refetch: refetchLaneTabs } = useQuery<LaneTabInput[]>({
    queryKey: viewerQueryKeys.lanesForOwner(currentUser?.id, profileData?.id),
    enabled: Boolean(profileData?.id) && !isFederated,
    queryFn: async () => {
      const lanes = await lanesService.listForOwner(profileData?.id ?? '');
      return lanes.map((lane) => ({ id: lane.id, name: lane.name }));
    },
  });
  const laneTabs = useMemo(() => laneTabsData ?? [], [laneTabsData]);

  // Every person — federated included — gets the full static strip, since the
  // data behind each tab is in Oxy/Mention's DB either way. Lane tabs are
  // spliced in after `posts`.
  const showsLikes =
    viewerOwnsProfile(profileData, currentUser?.id, isFederated) ||
    profileData?.privacy?.showLikes === true;
  const storefront = useCommerceStorefront(profileData?.isFederated ? undefined : profileData?.id);
  const shopLabel =
    storefront.isSuccess && storefront.data.state === 'available'
      ? t('commerce.shop', { defaultValue: 'Shop' })
      : undefined;
  const tabDescriptors = useMemo(
    () =>
      buildProfileTabDescriptors(
        {
          posts: t('profile.tabs.posts'),
          replies: t('profile.tabs.replies'),
          media: t('profile.tabs.media'),
          videos: t('profile.tabs.videos'),
          likes: t('profile.tabs.likes'),
          reposts: t('profile.tabs.reposts'),
          mentions: t('profile.tabs.mentions'),
          feeds: t('profile.tabs.feeds', { defaultValue: 'Feeds' }),
          starter_packs: t('profile.tabs.starter_packs', { defaultValue: 'Starter Packs' }),
          lists: t('profile.tabs.lists', { defaultValue: 'Lists' }),
          // A person has no writers tab — `profileTabsForAccountKind` drops it
          // for every kind but `channel`. The label is still passed because
          // `labels` covers every `ProfileTab` by contract: the caller has no
          // reason to know which subset survives, and an unused label costs one
          // `t()`.
          writers: t('profile.tabs.writers', { defaultValue: 'Writers' }),
          // Same contract, for the organization/project-only `jobs` tab
          // (OxyHQ/Mention#952) — most profiles here never render it either.
          jobs: t('profile.tabs.jobs', { defaultValue: 'Jobs' }),
          experience: t('profile.tabs.experience', { defaultValue: 'Experience' }),
        },
        laneTabs,
        profileData?.kind,
        false,
        showsLikes,
        shopLabel,
      ),
    [t, laneTabs, profileData?.kind, showsLikes, shopLabel],
  );

  const activeIndex = profileTabIndex(tabDescriptors, activeKey);
  const activeDescriptor = tabDescriptors[activeIndex];
  const activeProfileTab = activeDescriptor?.tab ?? 'posts';
  const activeLaneId = activeDescriptor?.laneId;

  // Follow data — federated users are stored in Oxy, so useFollow works with
  // their Oxy ID.
  const stableUserId = profileData?.id || '';
  const {
    followerCount: rawFollowerCount,
    followingCount: rawFollowingCount,
    isFollowing: isFollowingProfileUser = false,
    toggleFollow,
    fetchStatus: refreshFollowStatus,
    fetchUserCounts: refreshFollowCounts,
  } = useFollow(stableUserId);
  // A federated account's Oxy graph holds only the follows made through this
  // server, so its stats are the origin's own totals instead — `undefined`, and
  // hidden, when the origin did not report one (see `profileAccountFacts`).
  const followerCount = profileData?.isFederated
    ? profileData.followersCount
    : (rawFollowerCount ?? 0);
  const followingCount = profileData?.isFederated
    ? profileData.followingCount
    : (rawFollowingCount ?? 0);

  // Show suggestions only on the follow ACTION, never on a revisit.
  const justFollowed = useJustFollowed(stableUserId, isFollowingProfileUser);

  const {
    subscribed,
    loading: subLoading,
    toggle: toggleSubscription,
  } = useSubscription(profileData?.id, currentUser?.id, currentUser?.id === profileData?.id);

  const design = profileData?.design;
  const avatarUri = design?.avatar;
  // A stored banner is shown whenever there is one. Whether the banner BAND
  // exists at all is not in question here — a person's layout has one, and an
  // account with no image set gets the tinted placeholder.
  const bannerUri = design?.bannerUrl;

  const isOwnProfile = viewerOwnsProfile(profileData, currentUser?.id, isFederated);
  const isPrivate = useMemo(() => isProfilePrivate(profileData), [profileData]);
  // Oxy serves the public reputation total on the profile itself, so it lands
  // with the follower counts. The stat is drawn ONLY for a positive total, so a
  // private profile (kept from non-followers), a federated or still-loading one,
  // and an account with no reputation yet all show nothing: none of those is a
  // measurement, and none may read as bad standing.
  const reputationTotal =
    (!isPrivate || isOwnProfile) && (profileData?.reputationTotal ?? 0) > 0
      ? profileData?.reputationTotal
      : undefined;
  // The badge level, inert beside the name everywhere but here: this page is where
  // a reader asking "what is this?" gets the explainer.
  const profileTrustLevel = trustLevelOf(profileData);
  const explainTrust = useCallback(
    () => showTrustInfo({ level: profileTrustLevel }),
    [profileTrustLevel],
  );

  const refreshProfileSurface = useCallback(async () => {
    await Promise.all([
      refreshAccount(),
      ...(profileData?.id && !isFederated ? [refetchLaneTabs()] : []),
      // `useFollow` reads one person only when it is given their id.
      ...(stableUserId ? [refreshFollowStatus(), refreshFollowCounts()] : []),
    ]);
  }, [
    refreshAccount,
    isFederated,
    refetchLaneTabs,
    profileData?.id,
    refreshFollowCounts,
    refreshFollowStatus,
    stableUserId,
  ]);

  // Number of action icons in the top-right cluster; sizes the scrolled name
  // overlay so a long display name truncates instead of sliding under them.
  const chrome = useProfileChrome({
    profileId: profileData?.id,
    currentTab: activeProfileTab,
    currentLaneId: activeLaneId,
  });

  // Clear cached feed data for private profiles
  useEffect(() => {
    if (isPrivate && !isOwnProfile && profileData?.id) {
      const { clearUserFeed } = usePostsStore.getState();
      FEED_TYPES.forEach((type) => {
        clearUserFeed(profileData.id, type);
      });
    }
  }, [isPrivate, isOwnProfile, profileData?.id]);

  // The stats row jumps to a tab BY NAME. Resolving the index at press time is
  // the whole reason `REPLIES_TAB_INDEX = 1` / `BOOSTS_TAB_INDEX = 5` are gone:
  // one lane on the profile shifts every tab after `posts`, and a stale constant
  // sends the reader somewhere else without failing anything.
  const selectTab = useCallback(
    (key: string) => {
      const index = profileTabIndex(tabDescriptors, key);
      const descriptor = tabDescriptors[index];
      if (!descriptor) return;
      if (descriptor.key === activeDescriptor?.key) {
        chrome.scrollToContent(profileTabsOffset(chrome.contentHeight));
        return;
      }
      onSelectTab(descriptor, profileTabHref(handle, descriptor));
    },
    [activeDescriptor?.key, chrome, handle, onSelectTab, tabDescriptors],
  );

  // The posts tab drawn natively (ProfileIsland): the summary as data, and what its presses do.
  const islandMutuals = useMutualFollowers(ISLAND_FEED ? profileData?.id : undefined);
  // The island's poke (ProfileHeader's usePoke): fetched only when the island draws the header.
  const {
    poked: islandPoked,
    loading: islandPokeLoading,
    toggle: toggleIslandPoke,
  } = usePoke(
    ISLAND_FEED ? profileData?.id : undefined,
    !ISLAND_FEED || isOwnProfile || Boolean(isFederated),
  );
  const [islandBioExpanded, setIslandBioExpanded] = useState(false);
  const router = useRouter();
  const islandSummary = useMemo<ProfileIslandSummary | undefined>(() => {
    if (!ISLAND_FEED || !profileData) return undefined;
    const showStats = !isPrivate || isOwnProfile;
    const stats: ProfileIslandStat[] = [];
    const stat = (
      key: string,
      count: number | null | undefined,
      label: string,
      pressable = true,
    ) => {
      if (count === undefined) return;
      stats.push({
        key,
        count: count === null ? '--' : formatCompactNumber(count),
        label,
        pressable,
      });
    };
    if (showStats) {
      stat('following', followingCount, t('profile.following'));
      stat(
        'followers',
        followerCount,
        t(profileData.kind === 'community' ? 'profile.members' : 'profile.followers'),
      );
      stat(
        'posts',
        profileData.postsCount ?? 0,
        t('profile.stats.posts', { count: profileData.postsCount ?? 0 }),
      );
      stat(
        'boosts',
        profileData.boostsCount ?? 0,
        t('profile.stats.boosts', { count: profileData.boostsCount ?? 0 }),
      );
      if (profileTabsForAccountKind(profileData.kind).includes('replies')) {
        stat(
          'replies',
          profileData.repliesCount ?? 0,
          t('profile.stats.replies', { count: profileData.repliesCount ?? 0 }),
        );
      }
      if (reputationTotal !== undefined)
        stat('reputation', reputationTotal, t('profile.stats.reputation'), false);
    }
    const { mutuals, total } = islandMutuals;
    let followedBy: string | undefined;
    if (total > 0 && mutuals.length > 0 && !islandMutuals.isPending) {
      const name1 = displayNameOrHandle(mutuals[0].name.displayName, mutuals[0].username);
      const name2 = mutuals[1]
        ? displayNameOrHandle(mutuals[1].name.displayName, mutuals[1].username)
        : undefined;
      followedBy =
        total === 1 || !name2
          ? t('profile.followedBy.one', { name1, defaultValue: 'Followed by {{name1}}' })
          : total === 2
            ? t('profile.followedBy.two', {
                name1,
                name2,
                defaultValue: 'Followed by {{name1}} and {{name2}}',
              })
            : t('profile.followedBy.many', {
                name1,
                name2,
                count: total - 2,
                defaultValue: 'Followed by {{name1}}, {{name2}} and {{count}} others',
              });
    }
    return {
      name: profileData.design.displayName || `@${handle}`,
      handle,
      verified: Boolean(profileData.verified),
      isFederated: Boolean(isFederated),
      avatar: feedIslandAvatar(avatarUri),
      banner: feedIslandAvatar(bannerUri),
      own: isOwnProfile && currentUser?.username === handle,
      following: isFollowingProfileUser,
      canFollow: Boolean(currentUser) && !isOwnProfile,
      canInteract: Boolean(canUsePrivateApi) && !isOwnProfile,
      canMessage: !isFederated,
      subscribed: Boolean(subscribed),
      canPoke: !isOwnProfile && !isFederated,
      poked: islandPoked,
      followsYou: !isOwnProfile && Boolean(profileData.followsYou),
      bio: profileIslandBio(
        profileData.bio ?? '',
        islandBioExpanded,
        t('profile.bio.readMore', 'Read more'),
      ),
      stats,
      location: profileData.primaryLocation || undefined,
      joined: profileData.createdAt
        ? `${t('profile.joined')} ${new Date(profileData.createdAt).toLocaleDateString('en-US', { month: 'long', year: 'numeric' })}`
        : undefined,
      followedBy,
      followedByAvatars: followedBy
        ? mutuals.slice(0, 3).map((m) => feedIslandAvatar(m.avatar) ?? '')
        : [],
      labels: {
        editProfile: t('profile.editProfile'),
        follow: t('profile.follow', { defaultValue: 'Follow' }),
        following: t('profile.following'),
        followsYou: t('profile.followsYou', { defaultValue: 'Follows you' }),
        pinned: t('post.pinned', { defaultValue: 'Pinned' }),
      },
    };
  }, [
    profileData,
    isPrivate,
    isOwnProfile,
    followingCount,
    followerCount,
    reputationTotal,
    islandMutuals,
    handle,
    isFederated,
    avatarUri,
    bannerUri,
    currentUser,
    isFollowingProfileUser,
    canUsePrivateApi,
    subscribed,
    islandPoked,
    islandBioExpanded,
    t,
  ]);
  const islandTabs = useMemo(
    () => tabDescriptors.map((d) => ({ key: d.key, label: d.label })),
    [tabDescriptors],
  );
  const handlePostsPress = useCallback(() => selectTab('posts'), [selectTab]);
  const handleRepostsPress = useCallback(() => selectTab('reposts'), [selectTab]);
  const handleRepliesPress = useCallback(() => selectTab('replies'), [selectTab]);

  const handleShare = useCallback(async () => {
    if (!profileData) return;
    const shareUrl = webUrl(`/@${handle}`);
    const shareMessage = t('profile.share.message', {
      name: profileData.design.displayName,
      defaultValue: `Check out ${profileData.design.displayName}'s profile on Mention!`,
    });
    await shareLink({
      title: t('profile.share.title', {
        name: profileData.design.displayName,
        defaultValue: `${profileData.design.displayName} on Mention`,
      }),
      message: shareMessage,
      url: shareUrl,
      copiedToast: t('widgetMenu.linkCopied'),
      errorToast: t('widgetMenu.shareFailed'),
    });
  }, [profileData, handle, t]);

  /**
   * `isOwnProfile` still governs everything else on this screen, and correctly:
   * edit-profile, analytics, settings and the lanes button all act on the
   * VIEWER'S OWN account, so operating an organization must not put them within
   * reach. Only the hostile menu asks the wider question.
   */
  const operatesThisAccount = useOperatesAccount({
    accountId: profileData?.id,
    accountKind: profileData?.kind,
  });

  // Mention has no DMs; a message to this person is a conversation in Allo.
  const openInAllo = useOpenInAllo();
  const handleDM = useCallback(
    () =>
      openInAllo(
        alloDirectMessageLinks(profileData?.id),
        t('profile.allo.notInstalled', {
          handle,
          defaultValue:
            'Allo is not installed. Get Allo to message @{{handle}}, or continue on the web.',
        }),
      ),
    [openInAllo, profileData?.id, handle, t],
  );

  // Open on remote instance (federated only)
  const handleOpenOnInstance = useCallback(() => {
    if (profileData?.actorUri) openExternalLink(profileData.actorUri);
  }, [profileData?.actorUri]);

  const userNameStyle = useMemo(
    () => ({
      name: { fontSize: 24, fontWeight: 'bold' as const, marginTop: 10, marginBottom: 4 },
      handle: { fontSize: 15, marginBottom: 12 },
      container: undefined,
    }),
    [],
  );

  const identity = useMemo(() => {
    if (!profileData) return null;
    // Passive "Follows you" tag inline to the right of the @handle when this
    // profile follows the viewer. Never shown on the viewer's own profile.
    const followsYouTag =
      !isOwnProfile && currentUser?.id && profileData.followsYou ? (
        <View className="bg-muted px-2 py-0.5 rounded-full">
          <Text className="text-muted-foreground text-xs font-medium" numberOfLines={1}>
            {t('profile.followsYou', { defaultValue: 'Follows you' })}
          </Text>
        </View>
      ) : undefined;
    return (
      <>
        <ProfileHeader
          galleryShareUrl={
            galleryProfilePermalink(profileData.username, profileRouteFamily(profileData)) ?? null
          }
          username={profileData.username}
          avatarUri={avatarUri}
          account={profileData}
          isOwnProfile={isOwnProfile}
          isFederated={profileData.isFederated}
          actorUri={profileData.actorUri}
          isFollowing={profileData.isFollowing}
          currentUsername={currentUser?.username}
          profileId={profileData.id}
          FollowButtonComponent={OxyFollowButton}
          followVerb={followVerbForAccountKind(profileData.kind)}
          interactionActions={
            canUsePrivateApi && !isOwnProfile ? (
              <>
                <Button
                  iconOnly
                  leadingIcon={subscribed ? RiNotification3Fill : RiNotification3Line}
                  onPress={toggleSubscription}
                  disabled={subLoading}
                  accessibilityLabel={
                    subscribed
                      ? t('profile.actions.unsubscribe', {
                          handle,
                          defaultValue: 'Stop notifying me about new posts from @{{handle}}',
                        })
                      : t('profile.actions.subscribe', {
                          handle,
                          defaultValue: 'Notify me about new posts from @{{handle}}',
                        })
                  }
                />
                {!isFederated && (
                  <Button
                    iconOnly
                    renderLeadingIcon={({ size, color }) => (
                      <RiSendPlaneFill width={size} height={size} fill={color} />
                    )}
                    onPress={handleDM}
                    accessibilityLabel={t('profile.actions.messageInAllo', {
                      handle,
                      defaultValue: 'Message @{{handle}} in Allo',
                    })}
                  />
                )}
              </>
            ) : undefined
          }
        />
        <View>
          <UserName
            name={profileData.design.displayName}
            handle={profileData.username}
            trustLevel={profileTrustLevel}
            isFederated={profileData.isFederated}
            kind={profileData.kind}
            // The profile is the ONE surface that opts the marker in: a reader
            // here has room for the answer, and the identity line is not itself
            // a link to somewhere else.
            onExplainNetwork={showFediverseInfo}
            onExplainTrust={explainTrust}
            copyableHandle
            asHeading
            variant="default"
            style={userNameStyle}
            handleTrailing={followsYouTag}
          />
          {/* Non-personal accounts route here too — an organization, a project
              or a bot is a `person`-FAMILY url (only `channel` gets `/c/`), and
              all four kinds carry categories. A personal account never has any,
              so this renders nothing for the overwhelming majority of
              profiles. */}
          <AccountCategoryLine accountCategories={profileData.accountCategories} align="start" />
          {/* A community's page is a remote profile like any other; this says
              what it is — a forum its members post into, which the follow
              button joins. */}
          {profileData.kind === 'community' && (
            <View className="flex-row mb-3">
              <Badge
                content={t('profile.communityLabel')}
                icon={RiGroupLine}
                size="label-small"
                variant="subtle"
              />
            </View>
          )}
          {/* A community takes posts from here, hosted here or remote; one hosted
              here also says who moderates it. */}
          {communitiesPreview && profileData.kind === 'community' && profileData.id && (
            <CommunityPanel
              communityId={profileData.id}
              username={profileData.username}
              hosted={isMentionCommunity(profileData)}
            />
          )}
          {profileData.movedTo && <ProfileMovedNotice movedTo={profileData.movedTo} />}
          {/* What a federated account's origin says about it: kept in memory of
              someone who died, or approving each follower. */}
          {(profileData.memorial || profileData.locked) && (
            <View className="flex-row flex-wrap gap-2 mb-3">
              {profileData.memorial && (
                <Badge
                  content={t('profile.memorial')}
                  icon={RiFlowerLine}
                  size="label-small"
                  variant="subtle"
                />
              )}
              {profileData.locked && (
                <Badge
                  content={t('profile.locked')}
                  icon={RiLockLine}
                  size="label-small"
                  variant="subtle"
                />
              )}
            </View>
          )}
          {isPrivate && (
            <View className="flex-row items-center gap-2 flex-wrap">
              <PrivateBadge privacySettings={profileData.privacy} />
            </View>
          )}
        </View>
      </>
    );
  }, [
    profileData,
    isOwnProfile,
    isPrivate,
    avatarUri,
    currentUser,
    userNameStyle,
    t,
    canUsePrivateApi,
    subscribed,
    toggleSubscription,
    subLoading,
    handle,
    isFederated,
    handleDM,
  ]);

  const summary = useMemo(() => {
    if (!profileData) return null;
    return (
      <View>
        <ProfileContent
          profileData={profileData}
          isOwnProfile={isOwnProfile}
          isPrivate={isPrivate}
          followingCount={followingCount}
          followerCount={followerCount}
          reputationTotal={reputationTotal}
          profileHandle={handle}
          identity={identity}
          showReplies={profileTabsForAccountKind(profileData.kind).includes('replies')}
          aboutHref={`/@${handle}/about`}
          followingHref={`/@${handle}/following`}
          followersHref={`/@${handle}/followers`}
          onPostsPress={handlePostsPress}
          onRepostsPress={handleRepostsPress}
          onRepliesPress={handleRepliesPress}
          onLayout={chrome.setContentHeight}
        />
        {!isOwnProfile && <SuggestedUsers visible={justFollowed} sourceUserId={profileData.id} />}
      </View>
    );
  }, [
    chrome.setContentHeight,
    followerCount,
    followingCount,
    handle,
    handleRepostsPress,
    handlePostsPress,
    handleRepliesPress,
    identity,
    isOwnProfile,
    isPrivate,
    justFollowed,
    profileData,
    reputationTotal,
  ]);

  const headerActions = (
    <>
      {!isOwnProfile && profileData && (
        <Button
          appearance="outline"
          tone="neutral"
          iconOnly
          leadingIcon={RiSparklingLine}
          onPress={() => askAlia(undefined, { text: t('profile.askAlia.prompt', { handle }) })}
          accessibilityLabel={t('profile.actions.askAlia', {
            handle,
            defaultValue: 'Ask Alia about @{{handle}}',
          })}
        />
      )}
      <Button.Group testID="profile-header-actions">
        {isFederated && (
          <Button
            iconOnly
            leadingIcon={RiExternalLinkLine}
            onPress={handleOpenOnInstance}
            accessibilityLabel={t('profile.actions.openOnInstance', {
              handle,
              defaultValue: 'Open @{{handle}} on their home instance',
            })}
          />
        )}

        <Button
          iconOnly
          leadingIcon={RiUpload2Line}
          onPress={handleShare}
          accessibilityLabel={t('profile.actions.share', {
            handle,
            defaultValue: "Share @{{handle}}'s profile",
          })}
        />
        {!isOwnProfile && canUsePrivateApi && (
          <ProfileMoreMenu profileData={profileData} viewerOperatesAccount={operatesThisAccount}>
            <Button
              iconOnly
              leadingIcon={RiMoreFill}
              accessibilityLabel={t('profile.actions.more', {
                handle,
                defaultValue: 'More options for @{{handle}}',
              })}
            />
          </ProfileMoreMenu>
        )}
      </Button.Group>
    </>
  );

  const seoPolicy = useProfileSEOPolicy(
    profileData?.privacy?.profileVisibility,
    profileData?.privacy?.searchEngineIndexing,
  );
  // The address this profile is canonically known by — the same `/@user@instance`
  // spelling the server's canonical uses, whatever case or alias the reader typed.
  const profileUrl = profileData?.username
    ? `${WEB_BASE_URL.replace(/\/$/, '')}${profileBasePath('person', profileData.username)}`
    : undefined;
  const seo = profileData ? (
    <SEO
      title={
        seoPolicy.server?.title ||
        t('seo.profile.title', {
          name: profileData.design.displayName,
          username: profileData.username,
          defaultValue: `${profileData.design.displayName} (@${profileData.username}) on Mention`,
        })
      }
      description={
        seoPolicy.server?.description ||
        (seoPolicy.detailsAllowed && profileData.bio
          ? t('seo.profile.description', {
              name: profileData.design.displayName,
              bio: profileData.bio,
              defaultValue: `View ${profileData.design.displayName}'s profile on Mention. ${profileData.bio}`,
            })
          : t('seo.profile.description', {
              name: profileData.design.displayName,
              bio: '',
              defaultValue: `View ${profileData.design.displayName}'s profile on Mention.`,
            }))
      }
      image={
        seoPolicy.server?.image || (seoPolicy.detailsAllowed ? avatarUri || bannerUri : undefined)
      }
      type="profile"
      url={seoPolicy.server?.url || profileUrl}
      ready={!loading && canonicalHref === null}
      robots={
        seoPolicy.robots === 'index,follow' && activeKey !== 'posts'
          ? 'noindex,follow'
          : seoPolicy.robots
      }
      jsonLd={
        seoPolicy.server?.jsonLd ||
        (seoPolicy.detailsAllowed
          ? {
              '@context': 'https://schema.org',
              '@type': 'ProfilePage',
              mainEntity: {
                '@type': schemaOrgEntityType(profileData.kind),
                name: profileData.design.displayName,
                alternateName: `@${handle}`,
                description: profileData.bio || undefined,
                url: profileUrl,
                image: avatarUri || undefined,
              },
            }
          : undefined)
      }
    />
  ) : active && !loading ? (
    <SEO
      title="Profile unavailable"
      description="This profile could not be loaded."
      robots="noindex,nofollow"
    />
  ) : null;

  const onIslandSummaryIntent = useCallback(
    (intent: FeedIslandIntent) => {
      const go = (href: string) => (router as { push: (h: never) => void }).push(href as never);
      switch (intent.kind) {
        case 'editProfile':
          requestSettings('/settings/edit-profile');
          break;
        case 'settings':
          requestSettings('/settings');
          break;
        case 'analytics':
          go('/insights');
          break;
        case 'about':
          go(`/@${handle}/about`);
          break;
        case 'inCommon':
          go(`/@${handle}/in-common`);
          break;
        case 'link':
          if (intent.href === 'bio') setIslandBioExpanded((v) => !v);
          break;
        case 'follow':
          // The SDK's follow, as OxyFollowButton writes it; the island redraws from useFollow.
          void toggleFollow?.().then(() => {
            if (currentUser?.id) notifyFeedRankingChanged(currentUser.id);
          });
          break;
        case 'subscribe':
          void toggleSubscription();
          break;
        case 'poke':
          if (!islandPokeLoading) void toggleIslandPoke();
          break;
        case 'message':
          handleDM();
          break;
        case 'stat':
          if (intent.href === 'following' || intent.href === 'followers')
            go(`/@${handle}/${intent.href}`);
          else selectTab(intent.href);
          break;
        default:
          break;
      }
    },
    [
      handle,
      router,
      selectTab,
      toggleFollow,
      currentUser?.id,
      toggleSubscription,
      handleDM,
      islandPokeLoading,
      toggleIslandPoke,
    ],
  );
  const island = useMemo(
    () =>
      islandSummary && profileData
        ? {
            id: profileData.id,
            summary: islandSummary,
            tabs: islandTabs,
            active: activeDescriptor?.key ?? 'posts',
            onSelectTab: selectTab,
            onSummaryIntent: onIslandSummaryIntent,
          }
        : undefined,
    [
      islandSummary,
      profileData,
      islandTabs,
      activeDescriptor?.key,
      selectTab,
      onIslandSummaryIntent,
    ],
  );

  return {
    ...account,
    accountColor: account.profileData?.design.color,
    accountProfile: account.profileData,
    profileData,
    loading,
    notFound,
    canonicalHref,
    isOwnProfile,
    isPrivate,
    bannerUri,
    tabDescriptors,
    activeDescriptor,
    chrome,
    headerActions,
    summary,
    seo,
    tabs: {
      tab: activeProfileTab,
      laneId: activeLaneId,
      profileId: profileData?.id,
      isPrivate,
      isOwnProfile,
      isFederated,
      actorUri: profileData?.actorUri,
      onProfileRefresh: refreshProfileSurface,
      island,
    },
    selectTab,
  };
}
