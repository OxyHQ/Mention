import { DetailSkeleton } from '@/components/loading/ContentSkeleton';
import { SupervisedFeatureGate } from '@/components/SupervisedFeatureGate.bloom';
import type React from 'react';
import { useEffect, useState, useCallback, useMemo } from 'react';
import { View, Text, RefreshControl, Platform, TouchableOpacity, Pressable } from 'react-native';
import { RiEditBoxLine } from '@oxy.so/bloom/icons/RiEditBoxLine';
import { RiGlobalLine } from '@oxy.so/bloom/icons/RiGlobalLine';
import { RiLinkM } from '@oxy.so/bloom/icons/RiLinkM';
import { RiLockLine } from '@oxy.so/bloom/icons/RiLockLine';
import { RiShare2Line } from '@oxy.so/bloom/icons/RiShare2Line';
import { RiUserAddFill } from '@oxy.so/bloom/icons/RiUserAddFill';
import { useRouter, useLocalSearchParams } from '@/lib/navigation/router';
import { useAuth } from '@oxy.so/services/ui/client';
import { useQuery } from '@tanstack/react-query';

import { Button } from '@oxy.so/bloom/button';
import { PageHeader } from '@oxy.so/bloom/page-header';
import { Screen, ScreenScrollView } from '@oxy.so/bloom/screen';
import { Avatar } from '@oxy.so/bloom/avatar';
import { MEDIA_VARIANT_AVATAR_LG } from '@mention/shared-types/post';
import { ProfileCard, ProfileCardSkeletonList } from '@/components/ProfileCard';

import Feed from '@/components/Feed/Feed';
import { Tabs, TabsTrigger } from '@oxy.so/bloom/tabs';
import { listsService } from '@/services/listsService';
import { subscribeToListChanges } from '@/services/listMutations';
import { useTheme } from '@oxy.so/bloom/theme';
import { useTranslation } from 'react-i18next';
import { EntityFollowButton } from '@/components/EntityFollowButton.bloom';
import { getNormalizedUserHandle, type User } from '@oxy.so/core';
import { ProfileHoverCard } from '@/components/ProfileHoverCard';
import { viewerQueryKeys } from '@/lib/viewerQueryKeys';
import { formatCompactNumber } from '@/utils/formatNumber';
import { shareLink } from '@/utils/shareLink';
import { webUrl } from '@/utils/webUrl';
import { EmptyState } from '@/components/common/EmptyState.bloom';
import { SignInRequired } from '@/components/common/SignInRequired.bloom';
import { trustScoreOf } from '@/utils/trustScore';
import { toElement, Embed } from '@oxy.so/bloom-language/core';

interface ListOwner {
  _id?: string;
  username?: string;
  displayName?: string;
  // Populated from `MentionListOwner` (avatar is `string | null`).
  avatar?: string | null;
}

interface ListData {
  _id?: string;
  id?: string;
  title?: string;
  description?: string;
  avatar?: string;
  isPublic?: boolean;
  owner?: ListOwner;
  createdBy?: ListOwner;
  creator?: ListOwner;
  ownerOxyUserId?: string;
  memberOxyUserIds?: string[];
  subscriberCount?: number;
}

const TABS_CONFIG = [
  { id: 'posts', labelKey: 'lists.tabs.posts' },
  { id: 'members', labelKey: 'lists.tabs.members' },
];

function ListDetailScreen() {
  const router = useRouter();
  const { id } = useLocalSearchParams<{ id: string }>();
  const { user } = useAuth();
  const theme = useTheme();
  const { t } = useTranslation();

  const [list, setList] = useState<ListData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [activeTab, setActiveTab] = useState('posts');

  // Stable across renders so the posts-tab Feed's `listHeaderComponent`
  // (which embeds this tab bar) keeps a stable element identity and the
  // memoized Feed does not re-render every parent render.
  const TABS = useMemo(
    () => TABS_CONFIG.map((tab) => ({ id: tab.id, label: t(tab.labelKey) })),
    [t],
  );

  const loadList = useCallback(async () => {
    if (!id) return;
    try {
      const data = await listsService.get(String(id));
      setList(data);
      setError(null);
    } catch {
      setError('Failed to load list');
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, [id]);

  useEffect(() => {
    loadList();
  }, [loadList]);

  // Auto-refresh when this list's membership/metadata changes anywhere in the
  // app (e.g. from a profile/post "Add to list" action). Re-fetching the list
  // produces fresh `memberOxyUserIds`, which changes the `<Feed authors>` filter
  // so the embedded feed re-fetches automatically — no manual refresh needed.
  useEffect(() => {
    return subscribeToListChanges((changedId) => {
      if (!id) return;
      if (changedId === null || String(changedId) === String(id)) {
        loadList();
      }
    });
  }, [id, loadList]);

  const onRefresh = useCallback(() => {
    setRefreshing(true);
    loadList();
  }, [loadList]);

  const listOwner = list?.owner || list?.createdBy || list?.creator;
  const isOwnList = Boolean(user?.id && list?.ownerOxyUserId === user.id);
  // One handle for the byline's link and its hover preview.
  const listOwnerHandle = getNormalizedUserHandle({ username: listOwner?.username }) ?? undefined;
  const memberCount = (list?.memberOxyUserIds || []).length;
  const subscriberCount = list?.subscriberCount ?? 0;
  const listId = String(list?._id || list?.id || id);

  const handleShare = useCallback(async () => {
    const url =
      Platform.OS === 'web'
        ? `${window.location.origin}/lists/${listId}`
        : webUrl(`/lists/${listId}`);
    await shareLink({
      title: list?.title || 'Check out this list',
      url,
      copiedToast: t('widgetMenu.linkCopied'),
      errorToast: t('widgetMenu.shareFailed'),
    });
  }, [listId, list?.title, t]);

  const bylineText = useMemo(() => {
    if (isOwnList) return t('lists.byYou', { defaultValue: 'List by you' });
    if (listOwner?.displayName) return `List by ${listOwner.displayName}`;
    if (listOwner?.username) return `List by @${listOwner.username}`;
    return 'List';
  }, [isOwnList, listOwner, t]);

  // Subheader (avatar + title + byline + stats + follow) and the tab bar are the
  // list page's scroll-away chrome. On the `posts` tab they are handed to the
  // scroll-owning <Feed> as its `listHeaderComponent` so the single virtualized
  // list owns the document scroll on web (mirrors `feeds/[id].tsx` and native's
  // `ListHeaderComponent`); on the `members` tab the same chrome renders inside
  // that tab's own <ScreenScrollView>. Declared after the data so it can read `list`.
  const renderSubheader = useCallback(
    () => (
      <View className="px-4 pt-3 pb-2">
        <View className="flex-row items-start gap-3">
          <Avatar
            source={list?.avatar || undefined}
            size={58}
            variant={MEDIA_VARIANT_AVATAR_LG}
            style={{ borderRadius: 12 }}
          />
          <View className="flex-1 justify-center">
            <Text
              className="text-foreground text-[22px] font-bold leading-[26px]"
              numberOfLines={4}
            >
              {list?.title || 'Untitled List'}
            </Text>
            <ProfileHoverCard username={isOwnList ? undefined : listOwnerHandle}>
              <Pressable
                onPress={() => {
                  if (listOwnerHandle && !isOwnList) {
                    router.push(`/@${listOwnerHandle}`);
                  }
                }}
                disabled={isOwnList || !listOwner?.username}
              >
                <Text className="text-muted-foreground text-sm mt-0.5">{bylineText}</Text>
              </Pressable>
            </ProfileHoverCard>
          </View>
        </View>

        {/* Description */}
        {list?.description ? (
          <Text className="text-foreground text-[15px] leading-[20px] mt-3">
            {list.description}
          </Text>
        ) : null}

        {/* Stats row */}
        <View className="flex-row items-center gap-4 mt-3 mb-1">
          <View className="flex-row items-center gap-1">
            <Text className="text-foreground text-sm font-semibold">
              {formatCompactNumber(memberCount)}
            </Text>
            <Text className="text-muted-foreground text-sm">
              {memberCount === 1 ? 'member' : 'members'}
            </Text>
          </View>
          <View className="flex-row items-center gap-1">
            <Text className="text-foreground text-sm font-semibold">
              {formatCompactNumber(subscriberCount)}
            </Text>
            <Text className="text-muted-foreground text-sm">
              {subscriberCount === 1
                ? t('lists.subscriberSingular', { defaultValue: 'subscriber' })
                : t('lists.subscriberPlural', { defaultValue: 'subscribers' })}
            </Text>
          </View>
          <View className="flex-row items-center gap-1">
            {list?.isPublic ? (
              <RiGlobalLine width={14} height={14} fill={theme.colors.textSecondary} />
            ) : (
              <RiLockLine width={14} height={14} fill={theme.colors.textSecondary} />
            )}
            <Text className="text-muted-foreground text-sm">
              {list?.isPublic ? 'Public' : 'Private'}
            </Text>
          </View>
          {!isOwnList ? (
            <View className="ml-auto">
              {toElement(
                EntityFollowButton({
                  entityType: 'list',
                  entityId: listId,
                  label: t('lists.followList', { defaultValue: 'Follow list' }),
                  followingLabel: t('lists.followingList', { defaultValue: 'Following' }),
                  size: 'sm',
                }),
              )}
            </View>
          ) : null}
        </View>
      </View>
    ),
    [
      list?.avatar,
      list?.title,
      list?.description,
      list?.isPublic,
      listOwner?.username,
      listOwnerHandle,
      isOwnList,
      bylineText,
      memberCount,
      subscriberCount,
      listId,
      theme.colors.textSecondary,
      t,
      router,
    ],
  );

  // Chrome (subheader + tab bar) handed to the posts-tab Feed as its
  // listHeaderComponent. A single element so the Feed treats it as one header.
  const postsTabHeader = useMemo(
    () => (
      <View>
        {renderSubheader()}
        <Tabs value={'posts'} onValueChange={setActiveTab} variant="underline">
          {TABS.map((tab: { id: string; label: string; count?: number }) => (
            <TabsTrigger key={tab.id} value={tab.id} label={tab.label} count={tab.count} />
          ))}
        </Tabs>
      </View>
    ),
    [renderSubheader, TABS, listId],
  );

  const headerActions = (
    <>
      <Button
        appearance="subtle"
        tone="neutral"
        iconOnly
        leadingIcon={Platform.OS === 'web' ? RiLinkM : RiShare2Line}
        onPress={handleShare}
        accessibilityLabel={
          Platform.OS === 'web'
            ? t('postActions.copyLink', { defaultValue: 'Copy link' })
            : t('videos.share', { defaultValue: 'Share' })
        }
      />
      {isOwnList ? (
        <Button
          appearance="subtle"
          tone="neutral"
          iconOnly
          leadingIcon={RiEditBoxLine}
          onPress={() => router.push(`/lists/${listId}/edit`)}
          accessibilityLabel={t('common.edit', { defaultValue: 'Edit' })}
        />
      ) : null}
    </>
  );

  // Loading state
  if (loading) {
    return (
      <Screen header={<PageHeader backLabel={t('common.back', { defaultValue: 'Back' })} />}>
        <ScreenScrollView>
          <DetailSkeleton />
        </ScreenScrollView>
      </Screen>
    );
  }

  // Error state
  if (error || !list) {
    return (
      <Screen
        header={
          <PageHeader
            title={t('lists.detail.title')}
            backLabel={t('common.back', { defaultValue: 'Back' })}
          />
        }
      >
        <ScreenScrollView
          contentView
          contentContainerStyle={{
            flex: 1,
            alignItems: 'center',
            justifyContent: 'center',
            gap: 12,
          }}
        >
          {toElement(
            EmptyState({
              illustration: error ? 'unavailable' : 'notFound',
              title: error || 'List not found',
              action: { label: t('common.retry'), onPress: loadList },
            }),
          )}
        </ScreenScrollView>
      </Screen>
    );
  }

  return (
    <Screen
      header={
        <PageHeader
          title={list.title || t('lists.detail.title')}
          backLabel={t('common.back', { defaultValue: 'Back' })}
          actions={headerActions}
        />
      }
    >
      {/* Tab content.
          `posts` is the ONLY feed tab and it is the scroll-owning virtualized
          <Feed> (no `scrollEnabled={false}`): on web it owns the document scroll
          via the window virtualizer, with the subheader + tab bar handed to it as
          its `listHeaderComponent` (so they scroll away with the content and the
          shell mask/rails/insets still apply); on native the Feed owns its own
          scroll + pull-to-refresh. The `members` tab renders NON-feed content
          inside its own <ScreenScrollView>, so no feed is embedded in a nested scroller
          anywhere here. Mirrors `feeds/[id].tsx`. */}
      {activeTab === 'posts' ? (
        memberCount === 0 ? (
          <ScreenScrollView
            refreshControl={
              <RefreshControl
                refreshing={refreshing}
                onRefresh={onRefresh}
                tintColor={theme.colors.primary}
              />
            }
          >
            {renderSubheader()}
            <Tabs value={activeTab} onValueChange={setActiveTab} variant="underline">
              {TABS.map((tab: { id: string; label: string; count?: number }) => (
                <TabsTrigger key={tab.id} value={tab.id} label={tab.label} count={tab.count} />
              ))}
            </Tabs>
            {toElement(
              EmptyState({
                title: t('lists.emptyPosts', { defaultValue: 'No posts yet' }),
                subtitle: t('lists.emptyPostsSubtext', {
                  defaultValue: 'Add people to this list to see their posts here',
                }),
                illustration: 'feed',
                containerStyle: { minHeight: 200 },
              }),
            )}
          </ScreenScrollView>
        ) : (
          <Feed
            type="mixed"
            filters={{ authors: (list.memberOxyUserIds || []).join(',') }}
            hideHeader
            listHeaderComponent={postsTabHeader}
          />
        )
      ) : (
        <ListMembers
          listId={listId}
          memberIds={list.memberOxyUserIds || []}
          isOwnList={isOwnList}
          refreshing={refreshing}
          onRefresh={onRefresh}
          header={
            <View>
              {renderSubheader()}
              <Tabs value={activeTab} onValueChange={setActiveTab} variant="underline">
                {TABS.map((tab: { id: string; label: string; count?: number }) => (
                  <TabsTrigger key={tab.id} value={tab.id} label={tab.label} count={tab.count} />
                ))}
              </Tabs>
            </View>
          }
        />
      )}
    </Screen>
  );
}

/** Member profiles stay fresh for 5 minutes — membership changes invalidate the list itself. */
const MEMBERS_STALE_TIME_MS = 5 * 60_000;

/** Upper bound on placeholder rows while member profiles resolve. */
const MAX_MEMBER_SKELETON_ROWS = 8;

/**
 * Members tab: shows list members as the shared user row.
 * For list owners, shows an "Add people" button.
 */
function ListMembers({
  listId,
  memberIds,
  isOwnList,
  refreshing,
  onRefresh,
  header,
}: {
  listId: string;
  memberIds: string[];
  isOwnList: boolean;
  refreshing: boolean;
  onRefresh: () => void;
  header?: React.ReactNode;
}) {
  const router = useRouter();
  const theme = useTheme();
  const { t } = useTranslation();
  const { oxyServices, user } = useAuth();

  // The list document carries only member ids — Oxy owns the identities, so the
  // profiles are resolved in ONE bulk call and rendered through the shared row.
  const { data: members = [], isPending } = useQuery<User[]>({
    queryKey: viewerQueryKeys.listMembers(user?.id, listId, memberIds),
    queryFn: () => oxyServices.users.getMany(memberIds),
    enabled: memberIds.length > 0,
    staleTime: MEMBERS_STALE_TIME_MS,
  });

  // The membership size is known before the profiles are: paint exactly that many
  // placeholder rows (capped) so the tab reserves its real height from the start.
  const resolvingMembers = isPending && memberIds.length > 0;
  const skeletonRowCount = Math.min(memberIds.length, MAX_MEMBER_SKELETON_ROWS);

  return (
    <ScreenScrollView
      refreshControl={
        <RefreshControl
          refreshing={refreshing}
          onRefresh={onRefresh}
          tintColor={theme.colors.primary}
        />
      }
    >
      {header}
      {isOwnList && (
        <TouchableOpacity
          className="flex-row items-center gap-3 px-4 py-3 border-b border-border"
          onPress={() => router.push(`/lists/${listId}/edit`)}
          activeOpacity={0.7}
        >
          <View className="w-10 h-10 rounded-full items-center justify-center bg-primary">
            <RiUserAddFill size="md" fill="#fff" />
          </View>
          <Text className="text-primary text-[15px] font-semibold">
            {t('lists.addPeople', { defaultValue: 'Add people' })}
          </Text>
        </TouchableOpacity>
      )}

      {memberIds.length === 0 ? (
        toElement(
          EmptyState({
            title: t('lists.emptyMembers', { defaultValue: 'No members yet' }),
            subtitle: isOwnList
              ? t('lists.emptyMembersSubtext', {
                  defaultValue: 'Add people to curate this list',
                })
              : undefined,
            illustration: 'people',
            containerStyle: { minHeight: 200 },
          }),
        )
      ) : (
        <View className="pt-2">
          <Text className="text-muted-foreground text-sm mb-2 px-4">
            {memberIds.length} {memberIds.length === 1 ? 'member' : 'members'}
          </Text>
          {resolvingMembers && (
            <ProfileCardSkeletonList count={skeletonRowCount} showFollowButton />
          )}
          {members.map((member) => (
            <ProfileCard
              key={member.id}
              profile={{
                id: member.id,
                username: member.username,
                name: member.name,
                avatar: member.avatar,
                color: member.color,
                // `trustScore` reaches the SDK `User` through its index signature
                // (typed `unknown`), so it is validated rather than cast.
                trustScore: trustScoreOf(member),
                isFederated: member.isFederated,
                kind: member.kind,
                instance: member.instance,
              }}
              showFollowButton
            />
          ))}
        </View>
      )}
    </ScreenScrollView>
  );
}

export default function AvailableListDetailScreen() {
  return toElement(SupervisedFeatureGate({ children: Embed(<ListDetailAccess />) }));
}

function ListDetailAccess() {
  const { canUsePrivateApi } = useAuth();
  const { t } = useTranslation();

  if (!canUsePrivateApi) {
    return (
      <Screen
        scroll="auto"
        header={
          <PageHeader
            title={t('lists.detail.title')}
            backLabel={t('common.back', { defaultValue: 'Back' })}
          />
        }
      >
        {toElement(
          SignInRequired({
            label: t('lists.signInRequired', { defaultValue: 'Sign in to use lists' }),
            description: t('lists.signInRequiredDesc', {
              defaultValue: 'Sign in to view and manage lists.',
            }),
          }),
        )}
      </Screen>
    );
  }

  return <ListDetailScreen />;
}
