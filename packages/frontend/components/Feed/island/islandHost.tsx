/**
 * What every Compose island of Mention's shares with its React Native host (Bloom ADR 0003): the
 * `BloomIsland` view and the `BloomIslands` channel (`:bloom-islands`, Bloom #1080), the theme
 * an island draws in, its intents as `BloomIslandEvent`s, the post's ⋯ menu presented from the
 * glyph pressed in the island, and the post intents carried out through the row's own
 * interactions and routes. `FeedIslandList` (the feed) and `PostDetailIslandList` (Post detail)
 * are its hosts.
 */
import { BLOOM_BENCH } from '@/config';
import {
  lazy,
  Suspense,
  type RefObject,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { DeviceEventEmitter, View, type ViewInstance } from 'react-native';
import { useBloomTheme, useColorTokens, useTheme } from '@oxy.so/bloom/theme';
import { resolveAvatarTint, type AvatarColor } from '@oxy.so/bloom/avatar';
import { useSurfaceFill } from '@oxy.so/bloom/styles';
import type { HydratedPost } from '@mention/shared-types';
import { DropdownMenu, DropdownMenuTrigger } from '@oxy.so/bloom/dropdown-menu';
import type { usePostInteractions } from '../postInteractions';

const PostMenuContent = lazy(() =>
  import('../PostMenuContent').then((m) => ({ default: m.PostMenuContent })),
);
import { profileHrefForUser } from '@/components/Profile/profileRoute';
import { openExternalLink } from '@/utils/openExternalLink';
import { presentSheet } from '@/utils/sheet';
import { useVideoMuteStore } from '@/stores/videoMuteStore';
import { patchPostReader, revealMedia, useReaderStateStore } from '@/stores/readerStateStore';
import type { WarningReader } from '@/utils/postWarning';
import { type FeedIslandIntent, islandAuthor } from './feedIslandData';
import { rememberPreparedProfile } from '@/components/Profile/island/preparedProfiles';
import { islands } from './islandChannel';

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

export { BloomIsland } from './bloomIslandView';

export { islands };

export const ISLAND_BENCH = BLOOM_BENCH;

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
/**
 * The island's theme as React Native's at the host: its preset, scheme and colours, handed to the
 * island. `scheme` overrides the scheme for an island that is always drawn on a dark surface (the
 * reels, which React Native draws in a dark colour scope).
 */
export function useIslandTheme(key: string, scheme?: 'light' | 'dark') {
  const { colorPreset } = useBloomTheme();
  const theme = useTheme();
  const tokens = useColorTokens();
  const backing = useSurfaceFill();
  const colors = useMemo(
    () => JSON.stringify({ ...tokens, ...avatarTints(theme), backing }),
    [tokens, theme, backing],
  );
  const drawn = scheme ?? (theme.isDark ? 'dark' : 'light');
  useMemo(
    () => islands?.setTheme(key, colorPreset ?? null, drawn, colors),
    [key, colorPreset, drawn, colors],
  );
  return { colorPreset, scheme: drawn, colors };
}

/**
 * What the reader has opened on each post (`readerStateStore`: content warnings, revealed media),
 * for an island's rows; a new function whenever any of it changes, so the rows are rebuilt.
 */
export function useIslandReader(): (postId: string) => WarningReader | undefined {
  const posts = useReaderStateStore((state) => state.posts);
  return useCallback((postId: string) => posts.get(postId), [posts]);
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
 * A post's ⋯ menu for a row of an island: the row's own menu (`PostMenuContent`, as `PostHeader`
 * hosts it), in Bloom's `DropdownMenu` from a trigger laid over the glyph pressed in the island,
 * and open from the start; closed, it unmounts.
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
  const [origin, setOrigin] = useState<{ x: number; y: number } | null>(null);
  const [open, setOpen] = useState(true);
  useEffect(() => {
    host.current?.measureInWindow((x, y) => setOrigin({ x, y }));
  }, [host]);
  if (!origin) return null;
  const place = {
    position: 'absolute' as const,
    left: anchor.x - origin.x,
    top: anchor.y - origin.y,
    width: anchor.width,
    height: anchor.height,
  };
  return (
    <View style={place} pointerEvents="box-none">
      <DropdownMenu
        open={open}
        onOpenChange={(next) => {
          setOpen(next);
          if (!next) onClosed();
        }}
      >
        <DropdownMenuTrigger asChild label={label}>
          <View style={{ width: anchor.width, height: anchor.height }} />
        </DropdownMenuTrigger>
        {open ? (
          <Suspense fallback={null}>
            <PostMenuContent
              post={post}
              isPostDetail={isPostDetail}
              source={source}
              onOpenArticle={() => {}}
              onInsights={() => {}}
            />
          </Suspense>
        ) : null}
      </DropdownMenu>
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
        trustLevel: a.trustLevel,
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
  sheetLabel?: (type: 'likes' | 'reposts') => string;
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
      if (interactions.requireSession()) void interactions.toggleRepost(post, feedDescriptor);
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
    case 'warning':
      // `ContentWarning`'s toggle: the answer belongs to the post, as PostItem keeps it.
      patchPostReader(post.id, (entry) => ({
        ...entry,
        contentWarningOpen: !entry.contentWarningOpen,
      }));
      break;
    case 'reveal':
      // One media item uncovered (`PostAttachmentMedia`), under the key the row sent.
      if (intent.href) revealMedia(post.id, intent.href);
      break;
    case 'stat':
      if (intent.href === 'quotes') go(`/p/${post.id}/quotes`);
      else if (intent.href === 'likes' || intent.href === 'reposts') {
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
