/**
 * The feed drawn by the `FeedIsland` Compose island (Bloom ADR 0003, M1), in place of the
 * FlashList, when the bundle is built with `EXPO_PUBLIC_BLOOM_ISLAND_FEED=1`. React Native keeps
 * the feed's data, its stores and its writes: this hands the island the rows' posts as JSON and
 * carries out each intent the island sends (`onIntent`) through the same interactions and routes
 * a `PostItem` row uses. The island itself is pure Bloom (`Sources/FeedIsland`), compiled to
 * Kotlin and Compose by `bloom build android`'s native backend.
 *
 * The host is React Native's `BloomIsland` view (registered by the build's `:bloom-islands`
 * library), named here directly: Mention's `.bloom` files are on the 1.x language, whose
 * pipeline has no `extern native`, so the standard library's `Island` is not reachable yet.
 *
 * The island is keyed (`islandKey`, one per feed): its posts reach it through the
 * `BloomIslands` module (`setProps(key, json)`) as soon as this list renders them, not with
 * React's commit, and its intents come back as `BloomIslandEvent`s. The home feed's island is
 * mounted at the root before any data (`FeedIslandRoot`, out of sight): it composes the posts
 * there, and the home screen's host draws that composition at once when it mounts.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { StyleSheet, View, type ViewInstance } from 'react-native';
import { benchMark } from '@/lib/bench';
import type { HydratedPost } from '@mention/shared-types';
import { useAuth } from '@oxy.so/services/ui/client';
import { useTranslation } from 'react-i18next';
import type { FeedProps } from '../useFeedCore';
import { usePostInteractions } from '../postInteractions';
import type { FeedRow } from '../feedRows';
import { feedIslandAvatar, feedIslandPostById, feedIslandPosts } from './feedIslandData';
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
} from './islandHost';
import { sendPostDetailFocal } from '@/components/Post/island/PostDetailIslandList';
import { useVideoMuteStore } from '@/stores/videoMuteStore';

/** A user's name as Bloom's avatar reads it (`accountName`): the display name, else the handle. */
function accountName(user: { name?: unknown; username?: string } | undefined): string | undefined {
  const name = user?.name as
    | string
    | { displayName?: string; full?: string; first?: string; last?: string }
    | undefined;
  const text =
    typeof name === 'string'
      ? name
      : name?.displayName?.trim() ||
        name?.full?.trim() ||
        [name?.first, name?.last].filter(Boolean).join(' ');
  return text?.trim() || user?.username?.trim() || undefined;
}

/** The island of the feed `descriptor` (the home's first tab is `for_you`). */
export function feedIslandKey(descriptor: string | undefined): string {
  return `feed:${descriptor ?? 'feed'}`;
}

/** How many rows the first props carry: more than a screen of the shortest rows. */
const FIRST_SCREEN = 6;

/**
 * The home feed's island, mounted at the root as the app starts, before the feed has data, the
 * size of the screen and out of sight: Compose and the island are up early, the posts compose
 * here the moment `FeedIslandList` hands them to the module, and the home screen's host (the
 * same key) then draws this composition at once. Mounted with `EXPO_PUBLIC_BLOOM_ISLAND_FEED=1`.
 */
export function FeedIslandRoot() {
  return (
    <BloomIsland
      island="FeedIsland"
      islandKey={feedIslandKey('for_you')}
      pointerEvents="none"
      style={styles.root}
    />
  );
}
interface Router {
  push: (href: never) => void;
}

export interface FeedIslandListProps {
  rows: readonly FeedRow[];
  /** The screen's feed tabs (Home's), drawn by the island above its first row. */
  tabs?: FeedProps['islandTabs'];
  /** The compose prompt above the first row (signed in only), and what it opens. */
  composer?: boolean;
  onComposePress?: () => void;
  router: unknown;
  feedDescriptor?: string;
  onLoadMore: () => void;
  topInset: number;
  bottomInset: number;
}

export function FeedIslandList({
  rows,
  tabs,
  composer,
  onComposePress,
  router,
  feedDescriptor,
  onLoadMore,
  topInset,
  bottomInset,
}: FeedIslandListProps) {
  const interactions = usePostInteractions();
  // The ⋯ menu a row of the island asked for, and the glyph it grows out of.
  const [menu, setMenu] = useState<{ post: HydratedPost; anchor: IslandAnchor } | null>(null);
  const hostRef = useRef<ViewInstance>(null);
  // The reader's content warnings and revealed media: the rows are rebuilt as they change.
  const reader = useIslandReader();
  const posts = useMemo(() => feedIslandPosts(rows, reader), [rows, reader]);
  const { user } = useAuth();
  const { t } = useTranslation();
  // The rows above the first post, as Feed's own list draws them: the tabs, then the composer.
  const header = useMemo(
    () => ({
      tabs: tabs?.tabs ?? [],
      active: tabs?.active ?? '',
      composer: composer === true && user != null,
      avatar: feedIslandAvatar(user?.avatar),
      name: accountName(user ?? undefined) ?? '',
      prompt: t('compose.placeholder'),
    }),
    [tabs?.tabs, tabs?.active, composer, user, t],
  );
  // The first screen's rows go first, alone: the island decodes and draws them while the rest of
  // the page follows a frame later.
  const [streamed, setStreamed] = useState(false);
  const firstScreen = !streamed && posts.length > FIRST_SCREEN;
  useEffect(() => {
    if (!firstScreen) return;
    const frame = requestAnimationFrame(() => setStreamed(true));
    return () => cancelAnimationFrame(frame);
  }, [firstScreen]);
  const key = feedIslandKey(feedDescriptor);
  // The app's one sound setting, as VideoPlayer's mute button sets it.
  const videoMuted = useVideoMuteStore((s) => s.isMuted);
  // The theme and the posts go to the island from this render, not the commit after it.
  const { colorPreset, scheme, colors } = useIslandTheme(key);
  const json = useMemo(() => {
    const shown = firstScreen ? posts.slice(0, FIRST_SCREEN) : posts;
    const text = JSON.stringify({ posts: shown, topInset, bottomInset, header, videoMuted });
    if (shown.length > 0) {
      // Bench: the first time the feed hands the island posts.
      benchMark('island-props');
      islands?.setProps(key, text);
    }
    return text;
  }, [key, posts, firstScreen, topInset, bottomInset, header, videoMuted]);

  useIslandIntents(key, (intent, anchor) => {
    if (intent.kind === 'more') {
      onLoadMore();
      return;
    }
    // The rows above the posts: a tab, the composer and its camera.
    if (intent.kind === 'tab') {
      tabs?.onSelect(intent.href);
      return;
    }
    if (intent.kind === 'compose') {
      if (onComposePress) onComposePress();
      else (router as Router).push('/compose' as never);
      return;
    }
    if (intent.kind === 'camera') {
      (router as Router).push('/camera' as never);
      return;
    }
    if (intent.kind === 'link') {
      openIslandLink(router, intent.href);
      return;
    }
    const post = feedIslandPostById(rows, intent.postId);
    if (!post) return;
    if (intent.kind === 'menu') {
      // The post's ⋯ menu, presented as the row's own is (the lens menu), growing out of the
      // glyph that was pressed in the island.
      if (anchor) setMenu({ post, anchor });
      return;
    }
    // Opening a post: its island draws it the moment Post detail mounts (`post:<id>`).
    if (intent.kind === 'open' || intent.kind === 'quote' || intent.kind === 'media') {
      sendPostDetailFocal(post, t);
    }
    carryOutPostIntent(intent, post, { interactions, router, feedDescriptor });
  });

  // Without the module (an older build), the host takes the posts as a prop.
  return (
    <View ref={hostRef} style={styles.island} collapsable={false}>
      <BloomIsland
        island="FeedIsland"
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
          label={t('postActions.title', { defaultValue: 'Post options' })}
          onClosed={() => setMenu(null)}
        />
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  island: { flex: 1 },
  root: { position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, opacity: 0 },
});
