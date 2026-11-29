/**
 * What every Compose island of Mention's shares with its React Native host (Bloom ADR 0003): the
 * `BloomIsland` view and the `BloomIslands` channel (`:bloom-islands`, Bloom #1080), the theme
 * an island draws in, its intents as `BloomIslandEvent`s, the post's ⋯ menu presented from the
 * glyph pressed in the island, and the post intents carried out through the row's own
 * interactions and routes. `FeedIslandList` (the feed) and `PostDetailIslandList` (Post detail)
 * are its hosts.
 */
import { lazy, Suspense, type RefObject, useEffect, useMemo, useRef, useState } from 'react';
import { Embed, Menu, toElement } from '@oxy.so/bloom-language';
import {
  DeviceEventEmitter,
  requireNativeComponent,
  View,
  TurboModuleRegistry,
  type TurboModule,
  type ViewInstance,
  type ViewProps,
} from 'react-native';
import { useBloomTheme, useColorTokens, useTheme } from '@oxy.so/bloom/theme';
import { resolveAvatarTint, type AvatarColor } from '@oxy.so/bloom/avatar';
import { useSurfaceFill } from '@oxy.so/bloom/styles';
import type { HydratedPost } from '@mention/shared-types';
import { describePostMenu, PostMenuActions } from '../PostMenu';
import { usePostInteractions } from '../postInteractions';
import { profileHrefForUser } from '@/components/Profile/profileRoute';
import { openExternalLink } from '@/utils/openExternalLink';
import { presentSheet } from '@/utils/sheet';
import { useVideoMuteStore } from '@/stores/videoMuteStore';
import { type FeedIslandIntent, islandAuthor } from './feedIslandData';
import { rememberPreparedProfile } from '@/components/Profile/island/preparedProfiles';

const EngagementList = lazy(() => import('@/components/Post/EngagementList'));

export interface IslandEvent {
  key: string;
  name: string;
  payload: string;
  /** The view the intent was pressed on, in the window's points (Bloom #1080). */
  anchor?: IslandAnchor;
}

export interface IslandAnchor {
  x: number;
  y: number;
  width: number;
  height: number;
}

interface NativeIslandProps extends ViewProps {
  island: string;
  islandKey?: string;
  props?: string;
  themePreset?: string;
  themeScheme?: string;
  /** The theme's resolved colours (`useColorTokens()`), as JSON: they win over the preset's. */
  themeColors?: string;
}

export const BloomIsland = requireNativeComponent<NativeIslandProps>('BloomIsland');

/** `:bloom-islands`' keyed channel: a keyed island's data, set off React's commit. */
interface BloomIslandsModule extends TurboModule {
  setProps(key: string, json: string): void;
  /**
   * Composes the key's island ahead of its host (a screen about to be pushed), so the host draws
   * it at once (Bloom #1080). Absent from an older native build: call it guarded.
   */
  prepare?(key: string, island: string): void;
  setTheme(key: string, preset: string | null, scheme: string | null, colors: string | null): void;
}

export const islands = TurboModuleRegistry.get<BloomIslandsModule>('BloomIslands');

export const ISLAND_BENCH = process.env.EXPO_PUBLIC_BLOOM_BENCH === '1';

/** The intents that write to the account (a bench build drops them). */
export const ISLAND_WRITES = new Set(['like', 'repost', 'save', 'reply', 'send']);

const AVATAR_TINTS: readonly AvatarColor[] = ['blue', 'lime', 'pink', 'neutral'];

/** The avatar discs' tints in `theme` (`avatarBlue`, `avatarBlueForeground`, …), which the island's theme has no token for. */
function avatarTints(theme: Parameters<typeof resolveAvatarTint>[0]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const color of AVATAR_TINTS) {
    const tint = resolveAvatarTint(theme, color);
    const name = `avatar${color[0]?.toUpperCase()}${color.slice(1)}`;
    out[name] = tint.background;
    out[`${name}Foreground`] = tint.foreground;
  }
  return out;
}

/**
 * The theme an island draws in: this screen's, as React Native resolved it (its accents, seed or
 * ambient colour), with the avatar tints and `backing` (the surface the island sits on, what a
 * lens in it samples). Sent to the key's island from this render, not the commit after it.
 */
export function useIslandTheme(key: string) {
  const { colorPreset } = useBloomTheme();
  const theme = useTheme();
  const tokens = useColorTokens();
  const backing = useSurfaceFill();
  const colors = useMemo(
    () => JSON.stringify({ ...tokens, ...avatarTints(theme), backing }),
    [tokens, theme, backing],
  );
  const scheme = theme.isDark ? 'dark' : 'light';
  useMemo(
    () => islands?.setTheme(key, colorPreset ?? null, scheme, colors),
    [key, colorPreset, scheme, colors],
  );
  return { colorPreset, scheme, colors };
}

/** The key's island intents (`onIntent`), read through a ref: the listener is added once per key. */
export function useIslandIntents(
  key: string,
  handler: (intent: FeedIslandIntent, anchor: IslandAnchor | undefined) => void,
) {
  const current = useRef(handler);
  current.current = handler;
  useEffect(() => {
    const subscription = DeviceEventEmitter.addListener(
      'BloomIslandEvent',
      (event: IslandEvent) => {
        if (event.key !== key || event.name !== 'onIntent') return;
        let intent: FeedIslandIntent;
        try {
          intent = JSON.parse(event.payload) as FeedIslandIntent;
        } catch {
          return;
        }
        current.current(intent, event.anchor);
      },
    );
    return () => subscription.remove();
  }, [key]);
}

/**
 * A post's ⋯ menu for a row of an island: the row's own menu (`describePostMenu`,
 * `PostMenuActions`), presented from a trigger laid over the glyph pressed in the island, and open
 * from the start (`.presented`); closed, it unmounts.
 */
export function IslandPostMenu({
  host,
  post,
  anchor,
  source,
  label,
  isPostDetail = false,
  onClosed,
}: {
  host: RefObject<ViewInstance | null>;
  post: HydratedPost;
  anchor: IslandAnchor;
  source: string | undefined;
  label: string;
  isPostDetail?: boolean;
  onClosed: () => void;
}) {
  const menuServices = usePostInteractions().menuServices();
  const [origin, setOrigin] = useState<{ x: number; y: number } | null>(null);
  useEffect(() => {
    host.current?.measureInWindow((x, y) => setOrigin({ x, y }));
  }, [host]);
  if (!menuServices || !origin) return null;
  const props = {
    post,
    isPostDetail,
    source,
    onOpenArticle: () => {},
    onInsights: () => {},
  };
  const rows = describePostMenu(props, menuServices);
  const place = {
    position: 'absolute' as const,
    left: anchor.x - origin.x,
    top: anchor.y - origin.y,
    width: anchor.width,
    height: anchor.height,
  };
  return (
    <View style={place} pointerEvents="box-none">
      {toElement(
        Menu(Embed(<View style={{ width: anchor.width, height: anchor.height }} />), ...rows)
          .actions(PostMenuActions(props))
          .presented([true, (open: boolean) => (open ? undefined : onClosed())])
          .label(label),
      )}
    </View>
  );
}

interface Router {
  push: (href: never) => void;
}

/** A link in a body or a card: a route of the app, or an address opened outside it. */
export function openIslandLink(router: unknown, href: string) {
  if (href.startsWith('/')) (router as Router).push(href as never);
  else if (href) openExternalLink(href);
}

/**
 * A tap on an author: the Profile's island (`profile:<id>`) is handed what the post knows of the
 * account (its name, handle, avatar and marks) and composed ahead (`prepare`), so the profile's
 * screen draws it while it loads, before its data (`preparedProfileKey`).
 */
export function prepareProfileIsland(user: HydratedPost['user'] | undefined): void {
  if (!islands || !user?.id || !user.username) return;
  const key = `profile:${user.id}`;
  const a = islandAuthor(user);
  islands.setProps(
    key,
    JSON.stringify({
      summary: {
        name: a.name,
        handle: a.handle,
        verified: a.isVerified,
        isFederated: a.isFederated,
        avatar: a.avatar,
      },
      tabs: [],
      active: 'posts',
      posts: [],
      topInset: 0,
      bottomInset: 0,
      videoMuted: useVideoMuteStore.getState().isMuted,
    }),
  );
  islands.prepare?.(key, 'ProfileIsland');
  rememberPreparedProfile(user.username, key);
}

export interface PostIntentContext {
  interactions: ReturnType<typeof usePostInteractions>;
  router: unknown;
  feedDescriptor?: string;
  /** "Likes" and "Reposts", the engagement sheets' titles. */
  sheetLabel?: (type: 'likes' | 'boosts') => string;
}

/**
 * Carries out an intent on `post` as the row's own interactions and routes do: like, repost,
 * save, share, send, reply, the author's profile, opening the post (or its media, its quote or
 * its parent), the focused post's counts, and a video's mute button (the app's one sound
 * setting, `useVideoMuteStore`, which the islands' props carry back as `videoMuted`).
 */
export function carryOutPostIntent(
  intent: FeedIslandIntent,
  post: HydratedPost,
  { interactions, router, feedDescriptor, sheetLabel }: PostIntentContext,
) {
  // A bench build (EXPO_PUBLIC_BLOOM_BENCH=1) runs on a real, signed-in account: it only views
  // and scrolls. Every write (like, repost, save, reply, send) is dropped and logged.
  if (ISLAND_BENCH && ISLAND_WRITES.has(intent.kind)) {
    console.log(`BLOOM_BENCH dropped-write ${intent.kind} ${post.id}`);
    return;
  }
  const go = (href: string | null | undefined) => {
    if (href) (router as Router).push(href as never);
  };
  switch (intent.kind) {
    case 'mute':
      void useVideoMuteStore.getState().toggleMuted();
      break;
    case 'like':
      if (interactions.requireSession()) void interactions.toggleLike(post, feedDescriptor);
      break;
    case 'repost':
      if (interactions.requireSession()) void interactions.toggleBoost(post, feedDescriptor);
      break;
    case 'save':
      if (interactions.requireSession()) void interactions.toggleSave(post, feedDescriptor);
      break;
    case 'share':
      interactions.share(post);
      break;
    case 'send':
      interactions.sendInAllo(post.id);
      break;
    case 'reply':
      if (interactions.requireSession()) go(`/compose?replyToPostId=${post.id}`);
      break;
    case 'profile':
      interactions.prefetchProfile(post.user?.id);
      prepareProfileIsland(post.user);
      go(profileHrefForUser(post.user) as string | null);
      break;
    case 'open':
    case 'quote':
    case 'media':
      go(`/p/${post.id}`);
      break;
    case 'parent':
      go(post.parentPostId ? `/p/${post.parentPostId}` : null);
      break;
    case 'stat':
      if (intent.href === 'quotes') go(`/p/${post.id}/quotes`);
      else if (intent.href === 'likes' || intent.href === 'boosts') {
        const type = intent.href;
        void presentSheet(
          (surface) => (
            <Suspense fallback={null}>
              <EngagementList postId={post.id} type={type} onClose={() => surface.dismiss()} />
            </Suspense>
          ),
          { label: sheetLabel?.(type) ?? type },
        );
      }
      break;
    default:
      break;
  }
}
