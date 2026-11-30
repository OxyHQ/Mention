/**
 * Post detail's thread drawn by the `PostDetailIsland` Compose island (Bloom ADR 0003), in place
 * of the FlashList, when the bundle is built with `EXPO_PUBLIC_BLOOM_ISLAND_FEED=1`. React Native
 * keeps the screen: its chrome, its data (the post, the thread above it, the replies feed) and the
 * reply prompt floating over the list. This hands the island the focused post, the ancestors and
 * the replies as JSON, and carries out its intents as the rows' own interactions and routes do.
 *
 * The island is keyed by the post (`post:<id>`). A feed's tap hands the key its focused post
 * before it navigates and has it composed ahead (`sendPostDetailFocal`: `setProps`, then
 * `prepare`), so the screen slides in with the post drawn; this host then sends the thread and
 * the replies as they load.
 */
import { useMemo, useRef, useState } from 'react';
import { StyleSheet, View, type ViewInstance } from 'react-native';
import type { HydratedPost } from '@mention/shared-types';
import type { TFunction } from 'i18next';
import { useTranslation } from 'react-i18next';
import { benchMark } from '@/lib/bench';
import { usePostInteractions } from '@/components/Feed/postInteractions';
import type { FeedRow } from '@/components/Feed/feedRows';
import {
  BloomIsland,
  carryOutPostIntent,
  type IslandAnchor,
  IslandPostMenu,
  islands,
  openIslandLink,
  useIslandIntents,
  useIslandReader,
  useIslandTheme,
} from '@/components/Feed/island/islandHost';
import {
  islandAncestors,
  islandFocalPost,
  islandReplies,
  postDetailPostById,
  type PostDetailIslandProps,
} from './postDetailIslandData';
import { useVideoMuteStore } from '@/stores/videoMuteStore';

/** The island of the post `id`. */
export function postDetailIslandKey(id: string): string {
  return `post:${id}`;
}

/**
 * The room Post detail's chrome took over its list the last time it drew (its header and the
 * reply prompt): a feed's tap hands the next post's island the same, so its first frame lies
 * where the screen's will.
 */
const lastInsets = { top: 0, bottom: 0 };

/**
 * A feed's tap on `post`: its island draws the focused post the moment Post detail mounts its
 * host, before the screen renders (`setProps` reaches the island's composition directly). The
 * thread above it and the replies follow from the screen.
 */
export function sendPostDetailFocal(post: HydratedPost, t: TFunction): void {
  if (!islands) return;
  const props: PostDetailIslandProps = {
    // A reply's thread above it is not known yet: no line into its avatar until it is.
    focal: islandFocalPost(post, t, false),
    ancestors: [],
    replies: [],
    topInset: lastInsets.top,
    bottomInset: lastInsets.bottom,
    videoMuted: useVideoMuteStore.getState().isMuted,
  };
  benchMark('detail-tap-props');
  const key = postDetailIslandKey(post.id);
  islands.setProps(key, JSON.stringify(props));
  // Composed now, ahead of the screen's host, so the screen slides in with the post drawn.
  islands.prepare?.(key, 'PostDetailIsland');
}

export interface PostDetailIslandListProps {
  post: HydratedPost;
  ancestors: readonly HydratedPost[];
  /** The replies feed's rows (`buildFeedRows`). */
  rows: readonly FeedRow[];
  router: unknown;
  feedDescriptor?: string;
  onLoadMore: () => void;
  topInset: number;
  bottomInset: number;
}

export function PostDetailIslandList({
  post,
  ancestors,
  rows,
  router,
  feedDescriptor,
  onLoadMore,
  topInset,
  bottomInset,
}: PostDetailIslandListProps) {
  const interactions = usePostInteractions();
  const { t } = useTranslation();
  const [menu, setMenu] = useState<{ post: HydratedPost; anchor: IslandAnchor } | null>(null);
  const hostRef = useRef<ViewInstance>(null);
  const key = postDetailIslandKey(post.id);
  const { colorPreset, scheme, colors } = useIslandTheme(key);
  const videoMuted = useVideoMuteStore((s) => s.isMuted);
  lastInsets.top = topInset;
  lastInsets.bottom = bottomInset;

  // The reader's content warnings and revealed media: the rows are rebuilt as they change.
  const reader = useIslandReader();
  const focal = useMemo(
    () => islandFocalPost(post, t, ancestors.length > 0, reader),
    [post, t, ancestors.length, reader],
  );
  const above = useMemo(() => islandAncestors(ancestors, reader), [ancestors, reader]);
  const replies = useMemo(() => islandReplies(rows, t, reader), [rows, t, reader]);
  // The island's props go to it from this render, not the commit after it.
  const json = useMemo(() => {
    const props: PostDetailIslandProps = {
      focal,
      ancestors: above,
      replies,
      topInset,
      bottomInset,
      videoMuted,
    };
    const text = JSON.stringify(props);
    benchMark('detail-props');
    islands?.setProps(key, text);
    return text;
  }, [key, focal, above, replies, topInset, bottomInset, videoMuted]);

  useIslandIntents(key, (intent, anchor) => {
    if (intent.kind === 'more') {
      onLoadMore();
      return;
    }
    if (intent.kind === 'link') {
      openIslandLink(router, intent.href);
      return;
    }
    const target = postDetailPostById(post, ancestors, rows, intent.postId);
    if (!target) return;
    if (intent.kind === 'menu') {
      if (anchor) setMenu({ post: target, anchor });
      return;
    }
    // The focused post opens nothing: it is the page it would open.
    if ((intent.kind === 'open' || intent.kind === 'media') && target.id === post.id) return;
    carryOutPostIntent(intent, target, {
      interactions,
      router,
      feedDescriptor,
      sheetLabel: (type) =>
        type === 'likes'
          ? t('post.likesTitle', { defaultValue: 'Likes' })
          : t('post.boostsTitle', { defaultValue: 'Reposts' }),
    });
  });

  return (
    <View ref={hostRef} style={styles.island} collapsable={false}>
      <BloomIsland
        island="PostDetailIsland"
        islandKey={key}
        props={islands ? undefined : json}
        themePreset={colorPreset}
        themeScheme={scheme}
        themeColors={colors}
        style={styles.island}
      />
      {menu ? (
        <IslandPostMenu
          host={hostRef}
          post={menu.post}
          anchor={menu.anchor}
          source={feedDescriptor}
          isPostDetail={menu.post.id === post.id}
          label={t('postActions.title', { defaultValue: 'Post options' })}
          onClosed={() => setMenu(null)}
        />
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  island: { flex: 1 },
});
