import { ListSkeleton } from '@/components/loading/ContentSkeleton';
import type React from 'react';
import { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { View } from 'react-native';
import { Screen } from '@oxy.so/bloom/screen';
import { VirtualList } from '@oxy.so/bloom/list';
import type { Href } from '@/lib/navigation/router';
import { useTranslation } from 'react-i18next';
import { PageHeader } from '@oxy.so/bloom/page-header';
import { Button } from '@oxy.so/bloom/button';
import { Text } from '@oxy.so/bloom/typography';
import { RiCloseLine } from '@oxy.so/bloom/icons/RiCloseLine';
import { type ExternalActorResolution, feedService } from '@/services/feedService';
import { ProfileCard, ProfileCardSkeletonList } from '@/components/ProfileCard';

import { useRouter } from '@/lib/navigation/router';
import { EmptyState } from '@/components/common/EmptyState';
import { logger } from '@oxy.so/core/logger';
import { profileHrefForUser, type ProfileLinkTarget } from '@/components/Profile/profileRoute';
import { OriginPersonRow } from '@/components/Post/OriginPersonRow';
import { useOriginPeople } from '@/hooks/useOriginPeople';
import type { PostOriginPerson, PostUser } from '@mention/shared-types';

/** Placeholder rows painted while the first page of engagers loads. */
const SKELETON_ROW_COUNT = 8;

/** An account Oxy holds, or somebody only the post's own network knows. */
type EngagerRow =
  | { key: string; user: PostUser }
  | { key: string; person: PostOriginPerson; actor?: ExternalActorResolution };

/**
 * The rows of one list: the accounts Mention holds, then whoever the post's own
 * network adds (`useOriginPeople` leaves out whoever is already here).
 */
function engagerRows(
  users: PostUser[],
  listed: PostOriginPerson[],
  resolved: ReadonlyMap<string, ExternalActorResolution>,
): EngagerRow[] {
  return [
    ...users.map((user) => ({ key: user.id, user })),
    ...listed.map((person) =>
      person.user
        ? { key: person.user.id, user: person.user }
        : { key: person.key, person, actor: resolved.get(person.key) },
    ),
  ];
}

interface EngagementListProps {
  postId: string;
  type: 'likes' | 'reposts';
  onClose: () => void;
  onNavigate?: (href: Href) => void;
}

const EngagementList: React.FC<EngagementListProps> = ({ postId, type, onClose, onNavigate }) => {
  const router = useRouter();
  const { t } = useTranslation();
  const requestGeneration = useRef(0);
  const [users, setUsers] = useState<PostUser[]>([]);
  const [loading, setLoading] = useState(true);
  const [hasMore, setHasMore] = useState(false);
  const [nextCursor, setNextCursor] = useState<string | undefined>();
  const [loadingMore, setLoadingMore] = useState(false);
  // The server says whether the post's own network can add to this list.
  const [hasOrigin, setHasOrigin] = useState(false);
  // The accounts listed people turned out to be: kept here, because a virtualized
  // row does not outlive its place on screen.
  const [resolved, setResolved] = useState<ReadonlyMap<string, ExternalActorResolution>>(
    () => new Map(),
  );
  const remember = useCallback((key: string, actor: ExternalActorResolution) => {
    setResolved((previous) => new Map(previous).set(key, actor));
  }, []);
  // A failed first page is an error, not an empty list: "No likes yet" under a
  // counter that says otherwise reads as lost data.
  const [failed, setFailed] = useState(false);
  const title =
    type === 'likes'
      ? t('post.likesTitle', { defaultValue: 'Likes' })
      : t('post.repostsTitle', { defaultValue: 'Reposts' });

  const loadUsers = useCallback(
    async (cursor?: string) => {
      const generation = requestGeneration.current;
      try {
        if (cursor) {
          setLoadingMore(true);
        }

        const result =
          type === 'likes'
            ? await feedService.getPostLikes(postId, cursor)
            : await feedService.getPostReposts(postId, cursor);

        if (generation !== requestGeneration.current) return;
        if (cursor) {
          setUsers((prev) => [...prev, ...result.users]);
        } else {
          setUsers(result.users);
        }

        setHasMore(result.hasMore);
        setNextCursor(result.nextCursor);
        setHasOrigin(result.origin === true);
        setFailed(false);
      } catch (error) {
        if (generation !== requestGeneration.current) return;
        logger.error(`Error loading ${type}`, error);
        // A failed later page keeps the rows already shown.
        if (!cursor) setFailed(true);
      } finally {
        if (generation === requestGeneration.current) {
          setLoading(false);
          setLoadingMore(false);
        }
      }
    },
    [postId, type],
  );

  useEffect(() => {
    void loadUsers();
    return () => {
      requestGeneration.current += 1;
    };
  }, [loadUsers]);

  // Asked once the list Mention holds is complete.
  const origin = useOriginPeople(postId, type, hasOrigin && !loading && !failed && !hasMore, users);
  const rows = useMemo(
    () => engagerRows(users, origin.people, resolved),
    [users, origin.people, resolved],
  );

  const handleLoadMore = useCallback(() => {
    if (!hasMore) {
      origin.loadMore();
    } else if (nextCursor && !loadingMore) {
      loadUsers(nextCursor);
    }
  }, [hasMore, nextCursor, loadingMore, loadUsers, origin.loadMore]);

  const openProfile = useCallback(
    (user: ProfileLinkTarget) => {
      onClose();
      const href = profileHrefForUser(user);
      if (href) {
        if (onNavigate) onNavigate(href);
        else router.push(href);
      }
    },
    [onClose, onNavigate, router],
  );

  const renderRow = useCallback(
    ({ item }: { item: EngagerRow }) => {
      if ('person' in item) {
        const { person } = item;
        return (
          <OriginPersonRow
            key={person.key}
            person={person}
            actor={item.actor}
            onResolved={(actor) => remember(person.key, actor)}
            onOpen={(actor) => openProfile({ username: actor.handle, isFederated: true })}
          />
        );
      }
      const { user } = item;
      return (
        <ProfileCard
          key={user.id}
          profile={{
            id: user.id,
            username: user.username,
            name: user.name,
            avatar: user.avatar,
            trustLevel: user.trustLevel,
            isFederated: user.isFederated,
            kind: user.kind,
            instance: user.instance,
            federation: user.federation,
          }}
          showFollowButton
          onPress={() => openProfile(user)}
        />
      );
    },
    [openProfile, remember],
  );

  // The local list is complete and the origin's is still being asked for.
  const awaitingOrigin =
    hasOrigin && !hasMore && (origin.status === 'idle' || origin.status === 'loading');
  const partialMessage = t('post.engagement.originPartial', {
    defaultValue: "This network doesn't share the full list, so some people may be missing.",
  });
  const unavailableMessage = t('post.engagement.originUnavailable', {
    defaultValue: "Couldn't load people from other networks.",
  });
  const truncatedMessage = t('post.engagement.originTruncated', {
    defaultValue: 'Only some of the people are shown.',
  });

  const footer = () => {
    if (loadingMore || (rows.length > 0 && awaitingOrigin)) return <ListSkeleton count={2} />;
    if (rows.length === 0 || !hasOrigin || hasMore) return undefined;
    const note =
      origin.status === 'not-exposed'
        ? partialMessage
        : origin.status === 'unavailable'
          ? unavailableMessage
          : origin.truncated && origin.status === 'done'
            ? truncatedMessage
            : undefined;
    if (!note) return undefined;
    return (
      <View className="items-center gap-2 px-4 py-4">
        <Text className="text-center text-sm text-muted-foreground">{note}</Text>
        {origin.status === 'unavailable' && (
          <Button appearance="subtle" tone="neutral" onPress={() => void origin.retry()}>
            {t('common.retry', { defaultValue: 'Retry' })}
          </Button>
        )}
      </View>
    );
  };

  const empty = () => {
    if (loading || awaitingOrigin) {
      return <ProfileCardSkeletonList count={SKELETON_ROW_COUNT} showFollowButton />;
    }
    if (failed) {
      return (
        <EmptyState
          error={{
            title: t('post.engagement.loadError', { defaultValue: "Couldn't load this list" }),
            message: t('post.engagement.loadErrorMessage', {
              defaultValue: 'Check your connection and try again.',
            }),
            onRetry: () => loadUsers(),
          }}
        />
      );
    }
    // Nothing held here and nothing readable there: not the same as nobody.
    if (hasOrigin && origin.status === 'unavailable') {
      return (
        <EmptyState
          error={{
            title: t('post.engagement.loadError', { defaultValue: "Couldn't load this list" }),
            message: unavailableMessage,
            onRetry: origin.retry,
          }}
        />
      );
    }
    if (hasOrigin && origin.status === 'not-exposed') {
      return (
        <EmptyState
          title={t('post.engagement.originNotShared', { defaultValue: 'List not available' })}
          subtitle={partialMessage}
          illustration="conversation"
        />
      );
    }
    // The network lists people none of whom can be shown: not nobody either.
    if (hasOrigin && (origin.truncated || origin.partial)) {
      return (
        <EmptyState
          title={t('post.engagement.originNoneShown', { defaultValue: 'Nobody to show' })}
          subtitle={
            origin.partial
              ? t('post.engagement.originFiltered', {
                  defaultValue: "Some people aren't shown to you.",
                })
              : truncatedMessage
          }
          illustration="conversation"
        />
      );
    }
    return (
      <EmptyState
        title={
          type === 'likes'
            ? t('post.engagement.noLikes', { defaultValue: 'No likes yet' })
            : t('post.engagement.noReposts', { defaultValue: 'No reposts yet' })
        }
        illustration="conversation"
      />
    );
  };

  return (
    <Screen
      header={
        <PageHeader
          title={title}
          onBack={null}
          safeArea={false}
          actions={
            <Button
              appearance="subtle"
              tone="neutral"
              iconOnly
              leadingIcon={RiCloseLine}
              accessibilityLabel={t('common.close', { defaultValue: 'Close' })}
              onPress={onClose}
            />
          }
        />
      }
    >
      <VirtualList
        screen={{}}
        data={loading || failed ? [] : rows}
        renderItem={renderRow}
        keyExtractor={(item) => item.key}
        onEndReached={handleLoadMore}
        onEndReachedThreshold={0.5}
        ListFooterComponent={footer()}
        ListEmptyComponent={empty()}
      />
    </Screen>
  );
};

export default EngagementList;
