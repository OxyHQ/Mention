/**
 * The Videos tab's reels as a Compose island (`Sources/VideosIsland`, Bloom ADR 0003, Videos P1),
 * when the bundle is built with `EXPO_PUBLIC_BLOOM_ISLAND_FEED=1` on Android: the pager, the page in
 * front playing, each reel's overlay and action column. The tab keeps its data, its handlers and
 * its chrome (the feed tabs over it); the island reports the page in front (`page`) and what the
 * reader does, and the tab carries it out as `VideoItem` does.
 */
import { useMemo } from 'react';
import { StyleSheet, View } from 'react-native';
import { useTranslation } from 'react-i18next';
import { useScreen } from '@oxy.so/bloom/screen';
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
  type VideoIslandSource,
  type VideosIslandProps,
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
  onBoost: (id: string, isBoosted: boolean) => void;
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
  onBoost,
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
  const { colorPreset, scheme, colors } = useIslandTheme(key);

  const json = useMemo(() => {
    const props: VideosIslandProps = {
      reels: videos.map((item) => videoIslandReel(item, t)),
      labels: videoIslandLabels(t),
      videoMuted: muted,
      bottomInset,
    };
    const text = JSON.stringify(props);
    benchMark('videos-props');
    islands?.setProps(key, text);
    return text;
  }, [videos, t, muted, bottomInset]);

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
        onBoost(item.id, Boolean(item.viewerState?.isBoosted));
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

const styles = StyleSheet.create({
  island: { flex: 1 },
});
