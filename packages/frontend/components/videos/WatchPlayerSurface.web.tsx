import {
  createContext,
  type ReactNode,
  useContext,
  useEffect,
  useLayoutEffect,
  useState,
} from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { Button } from '@oxy.so/bloom/button';
import { exitWatchFullscreen, useIsFullscreen, WatchFullscreenTarget } from './watchStage.web';
import { createStore, useStore, type StoreApi } from 'zustand';
import { useAppShellPanel, usePanelScrollContainer } from '@oxy.so/bloom/app-shell';
import { useOptionalPanelRouter } from '@oxy.so/bloom/panel-routing';
import { Screen } from '@oxy.so/bloom/screen';
import { useRouter } from '@/lib/navigation/router';
import { watchAddress, watchRoute, watchTarget } from '@/components/watch/watchRoutes';
import { LazyWatchPlaybackVideo, preloadWatchPlayback } from './WatchPlaybackBoundary.web';
import type { WatchPlaybackSource } from './WatchPlaybackVideo';
import type {
  WatchPlaybackProviderProps,
  WatchPlayerSurfaceProps,
  WatchVideoRailFrameProps,
} from './WatchPlayerSurface';

// Leave room for the sticky header and move before Bloom's half-visible playback cutoff.
const DOCK_THRESHOLD = 0.6;
// The rail's screen viewport excludes its own bottom bar. Size the player against
// the panel instead, so a short window cannot push the dock above the viewport.
const panelHeight =
  'calc(100dvh - var(--bloom-panel-inset-top, 0px) - var(--bloom-panel-inset-bottom, 0px))';
const inlineSize = { minHeight: `min(156px, ${panelHeight})` };
const dockGap = '0.75rem';
const dockSize = { marginBottom: dockGap, maxHeight: `calc(${panelHeight} - ${dockGap})` };

interface WatchSession extends WatchPlaybackSource {
  postId: string;
  mediaIndex: number;
  canContinue: boolean;
  surface: HTMLDivElement;
}

interface InlineTarget {
  node: HTMLDivElement;
  viewport: HTMLElement | null;
  dockable: boolean;
}

interface WatchPlaybackState {
  session?: WatchSession;
  started?: boolean;
  inline?: InlineTarget;
  rail?: { postId?: string; node: HTMLDivElement };
}

const WatchPlaybackContext = createContext<StoreApi<WatchPlaybackState> | null>(null);

export function WatchPlaybackProvider({ children, pathname }: WatchPlaybackProviderProps) {
  const [playback] = useState(() => createStore<WatchPlaybackState>(() => ({})));
  return (
    <WatchPlaybackContext.Provider value={playback}>
      {children}
      <WatchPlaybackHost playback={playback} pathname={pathname} />
    </WatchPlaybackContext.Provider>
  );
}

export function WatchPlayerSurface({
  video,
  focused,
  dockable,
  concealed,
  canContinue,
  children,
}: WatchPlayerSurfaceProps) {
  const shared = useContext(WatchPlaybackContext);
  // A Deck column navigates on its own history, which the shared host never
  // sees: it would drop the session. The column draws its own player.
  const inColumn = Boolean(useOptionalPanelRouter());
  const playback = inColumn ? null : shared;
  const panel = usePanelScrollContainer<HTMLElement>();
  const [node, setNode] = useState<HTMLDivElement | null>(null);
  const {
    post: { id: postId },
    mediaIndex,
    source,
    fallbackSource,
    poster,
    startAt,
    media,
  } = video;
  useLayoutEffect(() => {
    if (!playback || !node || !focused || concealed) return;
    const inline = { node, dockable, viewport: panel?.current ?? null };
    const { session, started } = playback.getState();
    const sameVideo = session?.postId === postId && session.mediaIndex === mediaIndex;
    const surface = sameVideo ? session.surface : node.ownerDocument.createElement('div');
    surface.className = 'h-full w-full';
    playback.setState({
      inline,
      session: {
        postId,
        mediaIndex,
        source,
        fallbackSource,
        poster,
        startAt,
        media,
        canContinue,
        surface,
      },
      started: sameVideo && started,
    });
    return () => {
      if (playback.getState().inline === inline) playback.setState({ inline: undefined });
    };
  }, [
    playback,
    panel,
    node,
    focused,
    concealed,
    dockable,
    postId,
    mediaIndex,
    source,
    fallbackSource,
    poster,
    startAt,
    media,
    canContinue,
  ]);

  return (
    <div
      ref={setNode}
      data-testid="watch-player-inline"
      // Screen already accounts for the shell gutters and any overlaid sign-in
      // banner. A wide column leaves 16rem of it for the title, author, actions
      // and description; a short window or landscape gives it all to the player,
      // so the transport stays visible.
      className="flex aspect-video w-full max-h-[max(min(24rem,var(--bloom-screen-viewport-height)),calc(var(--bloom-screen-viewport-height)_-_16rem))] flex-col items-center justify-center overflow-hidden bg-black"
      style={inlineSize}
    >
      {concealed ? (
        children
      ) : !playback && (focused || !inColumn) ? (
        <LazyWatchPlaybackVideo
          key={`${postId}:${mediaIndex}:${media?.history?.viewerId ?? ''}`}
          video={video}
          allowAdvance={focused}
          allowPictureInPicture={focused && canContinue}
        />
      ) : null}
    </div>
  );
}

function WatchPlaybackHost({
  playback,
  pathname,
}: Omit<WatchPlaybackProviderProps, 'children'> & { playback: StoreApi<WatchPlaybackState> }) {
  const { session, started, inline, rail } = useStore(playback);
  const route = watchRoute(pathname);
  const watchDetail = route === 'detail';
  const [target, setTarget] = useState<HTMLDivElement | null>(null);
  const fullscreen = useIsFullscreen(target);
  useLayoutEffect(() => {
    if (target) return () => exitWatchFullscreen(target);
  }, [target]);
  useEffect(() => {
    if (watchDetail) void preloadWatchPlayback();
  }, [watchDetail]);
  // The full-width catalog owns the whole window and has no player dock.
  // Release the old decoder here, as when starting a separate Clips session.
  const ownsWindow =
    pathname === '/clips' ||
    pathname.startsWith('/clips/') ||
    route === 'clips' ||
    route === 'catalog';
  const canContinue = session?.canContinue && started;
  const browsing = Boolean(canContinue && !watchDetail && !ownsWindow);
  const discard = Boolean(
    session &&
      (watchDetail
        ? pathname !== watchAddress(session.postId) &&
          pathname !== watchAddress(session.postId, session.mediaIndex)
        : ownsWindow || !canContinue),
  );
  useLayoutEffect(() => {
    if (discard && playback.getState().session === session) {
      playback.setState({ session: undefined, started: false });
    }
  }, [discard, playback, session]);

  // The permission belongs to a connected DOM element. Keep that element
  // across detail loads, but release the previous decoder as soon as we leave it.
  // Another requestFullscreen during autoplay would require a new user gesture.
  const active = discard ? undefined : session;
  return (
    <>
      {watchDetail && (
        <div
          ref={setTarget}
          data-testid="watch-player-fullscreen"
          hidden={!fullscreen}
          className="h-full w-full bg-black"
        >
          {fullscreen && target && (!active || !inline) && <ExitFullscreen target={target} />}
        </div>
      )}
      {active && (
        <WatchFullscreenTarget.Provider value={watchDetail ? target : null}>
          <WatchPlaybackMount
            key={`${active.postId}:${active.mediaIndex}:${active.media?.history?.viewerId ?? ''}`}
            session={active}
            inline={watchDetail ? inline : undefined}
            rail={rail?.postId === (browsing ? undefined : active.postId) ? rail?.node : undefined}
            browsing={browsing}
            playback={playback}
            fullscreen={watchDetail && fullscreen ? target : null}
          />
        </WatchFullscreenTarget.Provider>
      )}
    </>
  );
}

/** The next source can still be loading, unavailable or waiting for consent. */
function ExitFullscreen({ target }: { target: HTMLElement }) {
  const { t } = useTranslation();
  return (
    <div className="flex h-full items-center justify-center">
      <Button onPress={() => exitWatchFullscreen(target)}>{t('common.close')}</Button>
    </div>
  );
}

function moveSurface(surface: HTMLDivElement, target: HTMLDivElement) {
  if (surface.parentElement === target) return;
  // Preserve playing media and keyboard focus on browsers with atomic moves.
  if (surface.isConnected && target.isConnected && target.moveBefore) {
    target.moveBefore(surface, null);
  } else {
    target.appendChild(surface);
  }
}

// Move before the browser samples the player's visibility. Two intersection observers
// can otherwise see the old frame on a jump and pause an already docked video.
function trackDock(
  surface: HTMLDivElement,
  { node, viewport }: InlineTarget,
  rail: HTMLDivElement,
) {
  const owner = viewport ?? window;
  const offset = () => viewport?.scrollTop ?? window.scrollY;
  let cutoff = 0;
  let observing = true;

  // Scrolling only reads the offset. The inline placeholder keeps its size while docked.
  const place = () => moveSurface(surface, offset() > cutoff && rail.isConnected ? rail : node);
  const measure = () => {
    if (!observing) return;
    const { top, height } = node.getBoundingClientRect();
    const edge = viewport?.getBoundingClientRect().top ?? 0;
    cutoff = offset() + top - edge + height * (1 - DOCK_THRESHOLD);
    place();
  };
  measure();
  const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure);
  observer?.observe(node);
  if (viewport) observer?.observe(viewport);
  owner.addEventListener('scroll', place, { passive: true });
  window.addEventListener('resize', measure);
  return () => {
    observing = false;
    observer?.disconnect();
    owner.removeEventListener('scroll', place);
    window.removeEventListener('resize', measure);
  };
}

function WatchPlaybackMount({
  session,
  inline,
  rail,
  browsing,
  playback,
  fullscreen,
}: {
  fullscreen: HTMLDivElement | null;
  session: WatchSession;
  inline?: InlineTarget;
  rail?: HTMLDivElement;
  browsing: boolean;
  playback: StoreApi<WatchPlaybackState>;
}) {
  const { surface } = session;
  const router = useRouter();
  useLayoutEffect(() => () => surface.remove(), [surface]);

  useLayoutEffect(() => {
    if (fullscreen && inline) {
      moveSurface(surface, fullscreen);
      // The previous video's controls lost focus when its decoder was released.
      if (!surface.contains(surface.ownerDocument.activeElement)) {
        surface.querySelector<HTMLElement>('[data-testid="watch-player-controls"]')?.focus({
          preventScroll: true,
        });
      }
      return;
    }
    if (browsing && rail) {
      moveSurface(surface, rail);
      return;
    }
    const node = inline?.node;
    if (!node) {
      surface.remove();
      return;
    }
    if (!inline.dockable || !rail) {
      moveSurface(surface, node);
      return;
    }
    return trackDock(surface, inline, rail);
  }, [inline, rail, surface, browsing, fullscreen]);

  useEffect(() => {
    if (!browsing) return;
    const dismissWhenAnotherVideoPlays = ({ target }: Event) => {
      if (
        target instanceof HTMLVideoElement &&
        !surface.contains(target) &&
        !target.muted &&
        target.volume > 0 &&
        !target.autoplay &&
        !target.closest('[data-video-preview]')
      ) {
        playback.setState({ session: undefined, started: false });
      }
    };
    // Media events do not bubble. Capture also sees a player outside Watch's React subtree.
    document.addEventListener('playing', dismissWhenAnotherVideoPlays, true);
    return () => document.removeEventListener('playing', dismissWhenAnotherVideoPlays, true);
  }, [browsing, playback, surface]);

  useEffect(() => {
    if (!rail) return;
    const openFromPicture = (event: MouseEvent) => {
      const target = event.target;
      if (
        surface.parentElement !== rail ||
        event.button !== 0 ||
        !(target instanceof Element) ||
        document.fullscreenElement?.contains(surface) ||
        surface.contains(document.fullscreenElement) ||
        target.closest(
          'button, input, a, [role="button"], [role="switch"], [role="slider"], [role="link"]',
        )
      ) {
        return;
      }
      event.stopPropagation();
      if (browsing) {
        router.push(
          watchTarget(session.postId, session.mediaIndex, undefined, session.media?.queue),
        );
      } else {
        inline?.node.scrollIntoView({ block: 'center', inline: 'nearest' });
      }
    };
    // The controls share the player's tap layer. Leave their events with the original player.
    surface.addEventListener('click', openFromPicture, true);
    return () => surface.removeEventListener('click', openFromPicture, true);
  }, [
    browsing,
    inline,
    rail,
    router,
    session.mediaIndex,
    session.postId,
    session.media?.queue,
    surface,
  ]);

  return createPortal(
    <LazyWatchPlaybackVideo
      video={session}
      allowAdvance={Boolean(inline) && !browsing}
      allowPictureInPicture={session.canContinue && (Boolean(inline) || browsing)}
      onPlaybackStart={
        session.canContinue
          ? () => {
              if (!playback.getState().started) playback.setState({ started: true });
            }
          : undefined
      }
    />,
    surface,
  );
}

export function WatchBrowseRail({ children }: { children: ReactNode }) {
  const playback = useContext(WatchPlaybackContext);
  return playback ? <BrowseRail playback={playback}>{children}</BrowseRail> : children;
}

function BrowseRail({
  playback,
  children,
}: {
  playback: StoreApi<WatchPlaybackState>;
  children: ReactNode;
}) {
  const panel = useAppShellPanel();
  const session = useStore(playback, (state) => (state.started ? state.session : undefined));
  const showPlayer =
    session?.canContinue && panel.visibilityReady !== false && panel.active !== false;
  return (
    <Screen
      scroll={showPlayer ? 'auto' : 'none'}
      bottomBar={showPlayer ? <WatchDock /> : undefined}
    >
      {children}
    </Screen>
  );
}

function WatchDock({ postId }: { postId?: string }) {
  const playback = useContext(WatchPlaybackContext);
  const [node, setNode] = useState<HTMLDivElement | null>(null);
  useLayoutEffect(() => {
    if (!playback || !node) return;
    const rail = { postId, node };
    playback.setState({ rail });
    return () => {
      if (playback.getState().rail === rail) playback.setState({ rail: undefined });
    };
  }, [playback, node, postId]);
  return (
    <div
      ref={setNode}
      data-testid={postId ? 'watch-player-dock' : 'watch-browse-player-dock'}
      className="mx-4 aspect-video overflow-hidden rounded-xl bg-black empty:hidden"
      style={dockSize}
    />
  );
}

export function WatchVideoRailFrame({ postId, children }: WatchVideoRailFrameProps) {
  return (
    <Screen scroll="auto" bottomBar={<WatchDock postId={postId} />} testID="watch-video-rail">
      {children}
    </Screen>
  );
}
