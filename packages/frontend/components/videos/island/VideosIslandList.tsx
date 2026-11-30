/**
 * The Videos tab's reels as a Compose island (`Sources/VideosIsland`, Bloom ADR 0003, Videos P1),
 * when the bundle is built with `EXPO_PUBLIC_BLOOM_ISLAND_FEED=1` on Android: the pager, the page in
 * front playing, each reel's overlay and action column. The tab keeps its data, its handlers and
 * its chrome (the feed tabs over it); the island reports the page in front (`page`) and what the
 * reader does, and the tab carries it out as `VideoItem` does.
 */
import { useCallback, useEffect, useMemo, useRef } from 'react';
import { StyleSheet, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { useScreen } from '@oxy.so/bloom/screen';
import { toast } from '@oxy.so/bloom/toast';
import { useEntities } from '@oxy.so/bloom-data';
import {
  User as UserRecord,
  useAuth,
  useFollow,
  useFollowErrorMessage,
} from '@oxy.so/services/ui/client';
import { notifyFeedRankingChanged } from '@/stores/feedRankingInvalidation';
import { revealMedia, useConcealedPostIds } from '@/stores/readerStateStore';
import { BENCH_VIDEOS } from '@/config';
import { benchMark } from '@/lib/bench';
import { useRouter } from '@/lib/navigation/router';
import { profileHrefForUser } from '@/components/Profile/profileRoute';
import {
  BloomIsland,
  islands,
  useIslandIntents,
  useIslandTheme,
} from '@/components/Feed/island/islandHost';
import {
  type VideoIslandFollow,
  type VideoIslandSource,
  type VideosIslandProps,
  reelMediaKey,
  videoIslandLabels,
  videoIslandReel,
} from './videosIslandData';

/** The Videos island's one key: the tab keeps one composition. */
export const VIDEOS_ISLAND_KEY = 'videos';

export interface VideosIslandListProps<T extends VideoIslandSource> {
  videos: readonly T[];
  muted: boolean;
  /** The reel now in front (the tab's `selectPost`). */
  onPage: (item: T) => void;
  onLike: (id: string, isLiked: boolean) => void;
  onComment: (id: string) => void;
  onRepost: (id: string, isReposted: boolean) => void;
  onSave: (id: string, isSaved: boolean) => void;
  onShare: (item: T) => void;
  onSendInAllo: (id: string) => void;
  onMutedChange: (muted: boolean) => void;
  onEndReached: () => void;
}

export function VideosIslandList<T extends VideoIslandSource>({
  videos,
  muted,
  onPage,
  onLike,
  onComment,
  onRepost,
  onSave,
  onShare,
  onSendInAllo,
  onMutedChange,
  onEndReached,
}: VideosIslandListProps<T>) {
  const { t } = useTranslation();
  const router = useRouter();
  const key = VIDEOS_ISLAND_KEY;
  // The reel's overlay clears the tab bar by this much, as `VideoItem`'s does: read here, inside the
  // tab's <Screen> (the screen component itself is outside it).
  const screen = useScreen();
  const bottomInset =
    (screen.bottomInsetHandled ?? screen.contentInsetsHandled) ? 0 : screen.bottomInset;
  // The app's own scheme, as React Native's reel takes it: the Videos screen sets no colour scope
  // (its overlay is white over the frame either way). A forced 'dark' here drew the host's light
  // tokens (the follow button's tint) under a dark scheme for a reader in light mode.
  const { colorPreset, scheme, colors } = useIslandTheme(key);
  const follow = useReelFollows(videos);
  // Reels still behind their warning (`ReelMediaGate`): the island draws the cover, never the video.
  const concealed = useConcealedPostIds(videos, reelMediaKey);

  const json = useMemo(() => {
    const props: VideosIslandProps = {
      reels: videos.map((item) =>
        videoIslandReel(item, t, undefined, follow.of(item), concealed.has(item.id)),
      ),
      labels: videoIslandLabels(t),
      videoMuted: muted,
      bottomInset,
    };
    const text = JSON.stringify(props);
    benchMark('videos-props');
    islands?.setProps(key, text);
    return text;
  }, [videos, t, muted, bottomInset, follow, concealed]);

  useIslandIntents(key, (intent) => {
    if (intent.kind === 'more') {
      onEndReached();
      return;
    }
    const item = videos.find((v) => v.id === intent.postId);
    if (!item) return;
    switch (intent.kind) {
      case 'page':
        onPage(item);
        return;
      case 'like':
        onLike(item.id, Boolean(item.viewerState?.isLiked));
        return;
      case 'reply':
        onComment(item.id);
        return;
      case 'repost':
        onRepost(item.id, Boolean(item.viewerState?.isReposted));
        return;
      case 'save':
        onSave(item.id, Boolean(item.viewerState?.isSaved));
        return;
      case 'share':
        onShare(item);
        return;
      case 'send':
        onSendInAllo(item.id);
        return;
      case 'mute':
        onMutedChange(!muted);
        return;
      case 'follow':
        follow.toggle(item);
        return;
      case 'reveal':
        // The reader's own reveal, shared with the feed's row (`ReelMediaGate`).
        revealMedia(item.id, reelMediaKey(item));
        return;
      case 'profile': {
        // The author's videos tab, as `VideoItem`'s author press does.
        const href = profileHrefForUser(item.user, 'videos');
        if (href) router.push(href);
        return;
      }
    }
  });

  return (
    <View style={styles.island} collapsable={false}>
      <BloomIsland
        island="VideosIsland"
        islandKey={key}
        props={islands ? undefined : json}
        themePreset={colorPreset}
        themeScheme={scheme}
        themeColors={colors}
        style={styles.island}
      />
    </View>
  );
}

/**
 * The reels' authors' follows, as `VideoItem`'s follow button (Oxy's `FollowButton`, through
 * Mention's) keeps them: shown for someone other than the reader, waiting while unknown or on its
 * way, resolved in one batch. A follow that lands moves the feed's ranking evidence (Mention's
 * `FollowButton`); one that fails says why.
 */
function useReelFollows<T extends VideoIslandSource>(videos: readonly T[]) {
  const { user, canUsePrivateApi } = useAuth();
  const viewerId = user?.id;
  // Oxy's button draws nothing for a signed-out reader; the Videos bench (signed out, its follows
  // seeded) draws it so the toggle can be compared with React Native's.
  const shown = canUsePrivateApi || BENCH_VIDEOS;
  const ids = useMemo(() => {
    const unique = new Set<string>();
    for (const item of videos) {
      const id = item.user?.id;
      if (id && id !== viewerId) unique.add(id);
    }
    return [...unique];
  }, [videos, viewerId]);
  const result = useFollow(ids);
  const multi = 'followData' in result ? result : undefined;
  const followData = multi?.followData;
  const toggleFollowForUser = multi?.toggleFollowForUser;
  const fetchAllStatuses = multi?.fetchAllStatuses;
  const clearErrorForUser = multi?.clearErrorForUser;
  // Known: the store holds the reader's relationship to them (Oxy's `isKnown`).
  const people = useEntities(UserRecord, ids);
  const known = useMemo(() => {
    const set = new Set<string>();
    ids.forEach((id, index) => {
      if (typeof people[index]?.relationship?.isFollowing === 'boolean') set.add(id);
    });
    return set;
  }, [ids, people]);
  useEffect(() => {
    if (ids.some((id) => !known.has(id))) void fetchAllStatuses?.();
  }, [ids, known, fetchAllStatuses]);

  const describe = useFollowErrorMessage();
  const pending = useRef(new Set<string>());
  useEffect(() => {
    for (const id of pending.current) {
      const entry = followData?.[id];
      if (!entry || entry.isLoading) continue;
      pending.current.delete(id);
      if (entry.error) {
        toast.error(describe(entry.error));
        clearErrorForUser?.(id);
      } else if (viewerId) {
        notifyFeedRankingChanged(viewerId);
      }
    }
  }, [followData, describe, clearErrorForUser, viewerId]);

  const of = useCallback(
    (item: VideoIslandSource): VideoIslandFollow => {
      const id = item.user?.id;
      if (!shown || !id || id === viewerId) return { show: false, isFollowing: false, busy: false };
      const entry = followData?.[id];
      return {
        show: true,
        isFollowing: Boolean(entry?.isFollowing) && known.has(id),
        busy: !known.has(id) || Boolean(entry?.isLoading),
      };
    },
    [followData, known, viewerId, shown],
  );
  const toggle = useCallback(
    (item: VideoIslandSource) => {
      const id = item.user?.id;
      if (!id || !toggleFollowForUser) return;
      const entry = followData?.[id];
      // Ignored while unknown or on its way, as Oxy's button is.
      if (!known.has(id) || entry?.isLoading) return;
      pending.current.add(id);
      toggleFollowForUser(id).catch(() => {
        pending.current.delete(id);
        toast.error(describe(null));
      });
    },
    [followData, known, toggleFollowForUser, describe],
  );
  return useMemo(() => ({ of, toggle }), [of, toggle]);
}

const styles = StyleSheet.create({
  island: { flex: 1 },
});
