/**
 * A person's Profile (posts tab) drawn by the `ProfileIsland` Compose island (Bloom ADR 0003),
 * behind `EXPO_PUBLIC_BLOOM_ISLAND_FEED`: the summary in the list's header slot, the tab strip
 * pinned as its first row, then the pinned post and the posts. React Native keeps the screen's
 * floating header and the data; the summary's intents go back to the profile
 * (`onSummaryIntent`), the rows' are the feed's.
 */
import { useMemo, useRef, useState } from 'react';
import { StyleSheet, View, type ViewInstance } from 'react-native';
import type { HydratedPost } from '@mention/shared-types';
import { useTranslation } from 'react-i18next';
import { benchMark } from '@/lib/bench';
import { usePostInteractions } from '@/components/Feed/postInteractions';
import type { FeedRow } from '@/components/Feed/feedRows';
import { feedIslandPostById, type FeedIslandIntent } from '@/components/Feed/island/feedIslandData';
import {
  BloomIsland,
  carryOutPostIntent,
  type IslandAnchor,
  IslandPostMenu,
  ISLAND_BENCH,
  islands,
  openIslandLink,
  useIslandIntents,
  useIslandReader,
  useIslandTheme,
} from '@/components/Feed/island/islandHost';
import { sendPostDetailFocal } from '@/components/Post/island/PostDetailIslandList';
import { useVideoMuteStore } from '@/stores/videoMuteStore';
import {
  type ProfileIslandProps,
  type ProfileIslandSummary,
  type ProfileIslandTab,
  profileIslandPinned,
  profileIslandPosts,
} from './profileIslandData';

/** What the profile hands the island: its summary, its tabs and what the summary's presses do. */
export interface ProfileIslandInput {
  /** The account's id: the island's key (`profile:<id>`). */
  id: string;
  summary: ProfileIslandSummary;
  tabs: ProfileIslandTab[];
  active: string;
  onSelectTab: (key: string) => void;
  /** A press in the summary: follow, editProfile, analytics, settings, stat, about, inCommon, link. */
  onSummaryIntent: (intent: FeedIslandIntent) => void;
  pinned?: HydratedPost | null;
}

export function profileIslandKey(id: string): string {
  return `profile:${id}`;
}

/** The kinds a summary sends; every other names a post. */
const SUMMARY_KINDS = new Set([
  'follow',
  'editProfile',
  'analytics',
  'settings',
  'stat',
  'about',
  'inCommon',
  'subscribe',
  'message',
  'poke',
]);

export interface ProfileIslandListProps {
  profile: ProfileIslandInput;
  rows: readonly FeedRow[];
  router: unknown;
  feedDescriptor?: string;
  onLoadMore: () => void;
  topInset: number;
  bottomInset: number;
}

export function ProfileIslandList({
  profile,
  rows,
  router,
  feedDescriptor,
  onLoadMore,
  topInset,
  bottomInset,
}: ProfileIslandListProps) {
  const interactions = usePostInteractions();
  const { t } = useTranslation();
  const [menu, setMenu] = useState<{ post: HydratedPost; anchor: IslandAnchor } | null>(null);
  const hostRef = useRef<ViewInstance>(null);
  const key = profileIslandKey(profile.id);
  const { colorPreset, scheme, colors } = useIslandTheme(key);
  const videoMuted = useVideoMuteStore((s) => s.isMuted);

  // The reader's content warnings and revealed media: the rows are rebuilt as they change.
  const reader = useIslandReader();
  const pinned = useMemo(
    () => profileIslandPinned(profile.pinned, reader),
    [profile.pinned, reader],
  );
  const posts = useMemo(
    () => profileIslandPosts(rows, profile.pinned?.id, reader),
    [rows, profile.pinned?.id, reader],
  );
  // The island's props go to it from this render, not the commit after it.
  const json = useMemo(() => {
    const props: ProfileIslandProps = {
      summary: profile.summary,
      tabs: profile.tabs,
      active: profile.active,
      pinned,
      posts,
      topInset,
      bottomInset,
      videoMuted,
    };
    const text = JSON.stringify(props);
    benchMark('profile-props');
    // Bench: the theme the island is handed (the profile's colour claim).
    if (ISLAND_BENCH)
      console.log(
        `BLOOM_BENCH profile-theme ${colorPreset ?? '-'} ${scheme} ${colors.slice(0, 160)}`,
      );
    islands?.setProps(key, text);
    return text;
  }, [
    key,
    profile.summary,
    profile.tabs,
    profile.active,
    pinned,
    posts,
    topInset,
    bottomInset,
    videoMuted,
    colorPreset,
    scheme,
    colors,
  ]);

  useIslandIntents(key, (intent, anchor) => {
    if (intent.kind === 'more') {
      onLoadMore();
      return;
    }
    if (intent.kind === 'tab') {
      profile.onSelectTab(intent.href);
      return;
    }
    if (SUMMARY_KINDS.has(intent.kind) || (intent.kind === 'link' && intent.href === 'bio')) {
      profile.onSummaryIntent(intent);
      return;
    }
    if (intent.kind === 'link') {
      openIslandLink(router, intent.href);
      return;
    }
    const post =
      profile.pinned && profile.pinned.id === intent.postId
        ? profile.pinned
        : feedIslandPostById(rows, intent.postId);
    if (!post) return;
    if (intent.kind === 'menu') {
      if (anchor) setMenu({ post, anchor });
      return;
    }
    // Opening a post: its island draws it the moment Post detail mounts (`post:<id>`).
    if (intent.kind === 'open' || intent.kind === 'quote' || intent.kind === 'media') {
      sendPostDetailFocal(post, t);
    }
    carryOutPostIntent(intent, post, { interactions, router, feedDescriptor });
  });

  // Without the module (an older build), the host takes the props as a prop.
  return (
    <View ref={hostRef} style={styles.island} collapsable={false}>
      <BloomIsland
        island="ProfileIsland"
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
});
