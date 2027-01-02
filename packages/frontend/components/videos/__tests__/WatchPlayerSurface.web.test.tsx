/** @jest-environment jsdom */

import { act, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import {
  WatchBrowseRail,
  WatchPlaybackProvider,
  WatchPlayerSurface,
  WatchVideoRailFrame,
} from '../WatchPlayerSurface.web';
import type { VideoPreview } from '../watchVideo';

jest.mock('react-native', () => ({
  View: ({ children }: { children: ReactNode }) => <div>{children}</div>,
}));
jest.mock('@oxy.so/bloom/screen', () => ({
  Screen: ({ children, bottomBar }: { children: ReactNode; bottomBar: ReactNode }) => (
    <div>
      {children}
      {bottomBar}
    </div>
  ),
}));
let mockViewport: { current: HTMLElement } | null = null;
jest.mock('@oxy.so/bloom/app-shell', () => ({
  useAppShellPanel: () => ({ active: true }),
  usePanelScrollContainer: () => mockViewport,
}));
const mockPush = jest.fn();
let mockPanelRouter: object | null = null;
jest.mock('@oxy.so/bloom/panel-routing', () => ({
  useOptionalPanelRouter: () => mockPanelRouter,
}));
jest.mock('@/lib/navigation/router', () => ({ useRouter: () => ({ push: mockPush }) }));
const mockPreload = jest.fn();
const mockSystemFullscreen = jest.fn();
jest.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
jest.mock('@oxy.so/bloom/button', () => ({
  Button: ({ children, onPress }: { children: ReactNode; onPress: () => void }) => (
    <button type="button" onClick={onPress}>
      {children}
    </button>
  ),
}));
jest.mock('../WatchPlaybackBoundary.web', () => {
  const { useWatchStage } =
    jest.requireActual<typeof import('../watchStage.web')>('../watchStage.web');
  return {
    preloadWatchPlayback: () => mockPreload(),
    LazyWatchPlaybackVideo: ({
      onPlaybackStart,
      allowPictureInPicture,
    }: {
      onPlaybackStart?: () => void;
      allowPictureInPicture?: boolean;
    }) => {
      const stage = useWatchStage();
      return (
        <>
          <video
            data-testid="watch-player-controls"
            tabIndex={0}
            onPlaying={onPlaybackStart}
            data-fullscreen={stage.fullscreen}
            data-pip={allowPictureInPicture}
          >
            <track kind="captions" />
          </video>
          <button type="button" aria-label="Pause" />
          <button
            type="button"
            aria-label="Fullscreen"
            onClick={(event) => {
              const node = event.currentTarget.parentElement;
              stage.change(!stage.fullscreen, {
                getContainer: () => node,
                onSystemFullscreen: mockSystemFullscreen,
              });
            }}
          />
        </>
      );
    },
  };
});

const video = {
  post: { id: 'one' },
  mediaIndex: 0,
  source: '/one.mp4',
} as VideoPreview;

const originalObserver = globalThis.ResizeObserver;
const observe = jest.fn();
const disconnect = jest.fn();
let resize: ResizeObserverCallback;
let inlineHeight = 300;
let elementTop = 0;
let measure: jest.SpyInstance;
let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;

beforeEach(() => {
  mockPreload.mockClear();
  mockPush.mockClear();
  mockPanelRouter = null;
  observe.mockClear();
  disconnect.mockClear();
  mockViewport = null;
  inlineHeight = 300;
  elementTop = 0;
  jest.replaceProperty(window, 'scrollY', 0);
  measure = jest.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
    this: HTMLElement,
  ) {
    const panel = mockViewport?.current;
    const top = this === panel ? elementTop : elementTop - (panel?.scrollTop ?? window.scrollY);
    return { top, height: inlineHeight, bottom: top + inlineHeight } as DOMRect;
  });
  globalThis.ResizeObserver = jest.fn((callback: ResizeObserverCallback) => {
    resize = callback;
    return { observe, disconnect } as unknown as ResizeObserver;
  }) as unknown as typeof ResizeObserver;
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  globalThis.ResizeObserver = originalObserver;
  jest.restoreAllMocks();
});

it('preloads controls only on the detail route, before the post has resolved', () => {
  const visit = (pathname: string) =>
    act(() => {
      root.render(<WatchPlaybackProvider pathname={pathname}>{null}</WatchPlaybackProvider>);
    });
  visit('/');
  visit('/watch');
  expect(mockPreload).not.toHaveBeenCalled();
  visit('/watch/one');
  expect(mockPreload).toHaveBeenCalledTimes(1);
  expect(container.querySelector('video,img')).toBeNull();
});

function render(pathname = '/watch/one', canContinue = true, item = video) {
  act(() => {
    root.render(
      <WatchPlaybackProvider pathname={pathname}>
        {pathname === `/watch/${item.post.id}` ? (
          <>
            <WatchPlayerSurface
              video={item}
              dockable
              focused
              concealed={false}
              canContinue={canContinue}
            >
              {null}
            </WatchPlayerSurface>
            <WatchVideoRailFrame postId={item.post.id}>
              <aside aria-label="Details" />
            </WatchVideoRailFrame>
          </>
        ) : (
          <>
            <main aria-label="Another page" />
            <div data-testid="right-column">
              <WatchBrowseRail>
                <aside aria-label="Widgets" />
              </WatchBrowseRail>
            </div>
          </>
        )}
      </WatchPlaybackProvider>,
    );
  });
}

function at(target: string, media = false) {
  return container.querySelector(`[data-testid="watch-player-${target}"]${media ? ' video' : ''}`);
}

function scrollPlayer(offset: number) {
  const panel = mockViewport?.current;
  if (panel) panel.scrollTop = offset;
  else Object.assign(window, { scrollY: offset });
  (panel ?? window).dispatchEvent(new Event('scroll'));
}

it.each([480, 156, 112])(
  'docks a %ipx player before it loses playback and restores it once visible',
  (height) => {
    inlineHeight = height;
    render();
    const player = at('inline', true);
    const show = (fraction: number) => act(() => scrollPlayer((1 - fraction) * height));

    // Jump past both the dock and playback thresholds within one scroll event.
    measure.mockClear();
    show(0);
    expect(at('dock', true)).toBe(player);
    show(0.45);
    expect(at('dock', true)).toBe(player);
    show(0.7);
    expect(at('inline', true)).toBe(player);
    show(0.55);
    expect(at('dock', true)).toBe(player);
    show(1);
    expect(at('inline', true)).toBe(player);
    expect(measure).not.toHaveBeenCalled();
  },
);

it('uses the restored panel position and remeasures after resizing, even while docked', () => {
  const panel = document.createElement('div');
  mockViewport = { current: panel };
  elementTop = 64;
  panel.scrollTop = 130;
  render();
  const player = at('dock', true);
  expect(player).toBeInstanceOf(HTMLVideoElement);
  expect(observe).toHaveBeenCalledWith(panel);

  inlineHeight = 440;
  act(() => resize([], {} as ResizeObserver));
  expect(at('inline', true)).toBe(player);
  act(() => scrollPlayer(320));
  expect(at('dock', true)).toBe(player);
  act(() => scrollPlayer(0));
  expect(at('inline', true)).toBe(player);
});

it('moves the original playing surface into the matching rail and back as the page scrolls', () => {
  render();
  const inline = at('inline');
  const player = at('inline', true);
  expect(player).toBeInstanceOf(HTMLVideoElement);
  expect(observe).toHaveBeenCalledWith(inline);
  act(() => scrollPlayer(260));
  expect(at('dock', true)).toBe(player);
  expect(at('inline', true)).toBeNull();
  const scrollBack = jest.fn();
  if (!inline || !(player instanceof HTMLVideoElement)) throw new Error('Missing Watch player');
  Object.defineProperty(inline, 'scrollIntoView', { value: scrollBack });
  act(() => player.click());
  expect(scrollBack).toHaveBeenCalledWith({ block: 'center', inline: 'nearest' });
  expect(mockPush).not.toHaveBeenCalled();

  act(() => scrollPlayer(90));
  expect(at('inline', true)).toBe(player);
  expect(at('dock', true)).toBeNull();
  render('/');
  expect(disconnect).toHaveBeenCalled();
});

it('keeps the same player across navigation and restores it to Watch', () => {
  render();
  const player = at('inline', true) as HTMLVideoElement;
  act(() => player.dispatchEvent(new Event('playing')));

  render('/');
  expect(
    container.querySelector(
      '[data-testid="right-column"] [data-testid="watch-browse-player-dock"] video',
    ),
  ).toBe(player);
  render('/explore');
  expect(
    container.querySelector(
      '[data-testid="right-column"] [data-testid="watch-browse-player-dock"] video',
    ),
  ).toBe(player);
  const pause = container.querySelector<HTMLButtonElement>(
    '[data-testid="watch-browse-player-dock"] button',
  );
  expect(pause).toBeInstanceOf(HTMLButtonElement);
  act(() => pause?.click());
  expect(mockPush).not.toHaveBeenCalled();
  act(() => player.click());
  expect(mockPush).toHaveBeenCalledWith({
    pathname: '/watch/[id]/[mediaIndex]',
    params: { id: 'one', mediaIndex: '0' },
  });

  render();
  expect(at('inline', true)).toBe(player);
  expect(container.querySelector('[data-testid="watch-browse-player-dock"]')).toBeNull();

  render('/watch/another');
  expect(container.querySelector('video')).toBeNull();
});

it('restricts picture-in-picture to public, continuable videos and revokes it in place', () => {
  render('/watch/one', false);
  const element = at('inline', true);
  expect(element?.getAttribute('data-pip')).toBe('false');
  render();
  expect(element?.getAttribute('data-pip')).toBe('true');
  act(() => scrollPlayer(900));
  expect(at('dock', true)).toBe(element);
  expect(element?.getAttribute('data-pip')).toBe('true');
  render('/watch/one', false);
  expect(element?.getAttribute('data-pip')).toBe('false');
});

it('releases videos that never played or are restricted to Watch', () => {
  render();
  render('/');
  expect(container.querySelector('video')).toBeNull();

  render('/watch/one', false);
  const player = at('inline', true) as HTMLVideoElement;
  act(() => player.dispatchEvent(new Event('playing')));
  render('/');
  expect(container.querySelector('video')).toBeNull();
});

it.each(['/clips', '/clips/another/2', '/watch/clips', '/watch', '/watch/films', '/watch/videos'])(
  'ends the Watch session when %s opens',
  (path) => {
    render();
    const player = at('inline', true) as HTMLVideoElement;
    act(() => player.dispatchEvent(new Event('playing')));
    render('/');
    expect(container.querySelector('[data-testid="watch-browse-player-dock"] video')).toBe(player);

    render(path);
    expect(player.isConnected).toBe(false);
    render('/');
    expect(container.querySelector('video')).toBeNull();
  },
);

it('dismisses the dock for another playing video but keeps it through silent animation', () => {
  render();
  const player = at('inline', true) as HTMLVideoElement;
  act(() => player.dispatchEvent(new Event('playing')));
  render('/');

  const other = document.createElement('video');
  other.muted = true;
  other.loop = true;
  container.querySelector('main')?.appendChild(other);
  act(() => other.dispatchEvent(new Event('playing')));
  expect(player.isConnected).toBe(true);
  act(() => player.dispatchEvent(new Event('playing')));
  expect(player.isConnected).toBe(true);

  other.loop = false;
  act(() => other.dispatchEvent(new Event('playing')));
  expect(player.isConnected).toBe(true);
  other.muted = false;
  other.autoplay = true;
  act(() => other.dispatchEvent(new Event('playing')));
  expect(player.isConnected).toBe(true);
  other.autoplay = false;
  other.dataset.videoPreview = 'true';
  act(() => other.dispatchEvent(new Event('playing')));
  expect(player.isConnected).toBe(true);
  delete other.dataset.videoPreview;
  act(() => other.dispatchEvent(new Event('playing')));
  expect(player.isConnected).toBe(false);
});

it('draws its own player in a Deck column, whose history the shared host cannot see', () => {
  mockPanelRouter = { key: 'column' };
  const column = (focused: boolean) => (
    <WatchPlaybackProvider pathname="/">
      <WatchPlayerSurface
        video={video}
        dockable={false}
        focused={focused}
        concealed={false}
        canContinue
      >
        {null}
      </WatchPlayerSurface>
    </WatchPlaybackProvider>
  );
  act(() => root.render(column(true)));
  expect(container.querySelector('[data-testid="watch-player-inline"] video')).not.toBeNull();

  act(() => root.render(column(false)));
  expect(container.querySelector('video')).toBeNull();
});

describe('Watch fullscreen', () => {
  const next = { ...video, post: { ...video.post, id: 'two' }, source: '/two.mp4' };
  let fullscreen: Element | null;
  function change(element: Element | null) {
    fullscreen = element;
    document.dispatchEvent(new Event('fullscreenchange'));
  }
  const enter = jest.fn(async function (this: Element) {
    change(this);
  });
  const exit = jest.fn(async () => change(null));
  beforeEach(() => {
    fullscreen = null;
    enter.mockClear();
    exit.mockClear();
    mockSystemFullscreen.mockClear();
    Object.defineProperty(Element.prototype, 'requestFullscreen', {
      configurable: true,
      value: enter,
    });
    Object.defineProperties(document, {
      fullscreenEnabled: { configurable: true, value: true },
      fullscreenElement: { configurable: true, get: () => fullscreen },
      exitFullscreen: { configurable: true, value: exit },
    });
  });
  afterEach(() => {
    Reflect.deleteProperty(Element.prototype, 'requestFullscreen');
    for (const name of ['fullscreenEnabled', 'fullscreenElement', 'exitFullscreen']) {
      Reflect.deleteProperty(document, name);
    }
  });
  function toggle() {
    const button = container.querySelector<HTMLButtonElement>('[aria-label="Fullscreen"]');
    if (!button) throw new Error('Missing fullscreen control');
    act(() => button.click());
  }

  it('keeps the browser grant as the next detail loads and exits to the new inline player', () => {
    render();
    const first = at('inline', true);
    toggle();
    const target = document.fullscreenElement;
    expect(target?.querySelector('video')).toBe(first);
    expect(first?.getAttribute('data-fullscreen')).toBe('true');
    render('/watch/two');
    expect(target?.isConnected).toBe(true);
    expect(first?.isConnected).toBe(false);
    expect(target?.querySelector('video')).toBeNull();
    render('/watch/two', true, next);
    const second = target?.querySelector('video');
    expect(second).toBeInstanceOf(HTMLVideoElement);
    expect(second?.getAttribute('data-fullscreen')).toBe('true');
    expect(document.activeElement).toBe(second);
    expect(enter).toHaveBeenCalledTimes(1);
    expect(exit).not.toHaveBeenCalled();
    toggle();
    expect(exit).toHaveBeenCalledTimes(1);
    expect(at('inline', true)).toBe(second);
    expect(second?.getAttribute('data-fullscreen')).toBe('false');
  });

  it('leaves fullscreen on navigation without replacing the playing video in the dock', () => {
    render();
    const player = at('inline', true) as HTMLVideoElement;
    act(() => player.dispatchEvent(new Event('playing')));
    toggle();
    render('/');
    expect(exit).toHaveBeenCalledTimes(1);
    expect(document.fullscreenElement).toBeNull();
    expect(container.querySelector('[data-testid="watch-browse-player-dock"] video')).toBe(player);
    render();
    expect(at('inline', true)).toBe(player);
    expect(player.getAttribute('data-fullscreen')).toBe('false');
  });

  it('offers an exit while loading and never reopens a cancelled grant', () => {
    render();
    toggle();
    render('/watch/two');
    const close = at('fullscreen')?.querySelector('button');
    expect(close?.textContent).toBe('common.close');
    act(() => close?.click());
    expect(document.fullscreenElement).toBeNull();
    render('/watch/two', true, next);
    expect(at('inline', true)?.getAttribute('data-fullscreen')).toBe('false');
    expect(enter).toHaveBeenCalledTimes(1);
  });

  it('ignores a pending dock callback when the user has gone fullscreen', () => {
    render();
    const player = at('inline', true);
    const pending = resize;
    toggle();
    act(() => {
      scrollPlayer(340);
      pending([], {} as ResizeObserver);
    });
    expect(at('fullscreen', true)).toBe(player);
    expect(at('dock', true)).toBeNull();
  });

  it('keeps the inline player and falls back to system fullscreen after a denial', async () => {
    render();
    const player = at('inline', true);
    enter.mockRejectedValueOnce(new Error('Fullscreen denied'));
    toggle();
    await act(async () => {});
    expect(mockSystemFullscreen).toHaveBeenCalledTimes(1);
    expect(at('inline', true)).toBe(player);
    expect(player?.getAttribute('data-fullscreen')).toBe('false');
  });

  it('does not close fullscreen owned by another surface', () => {
    render();
    act(() => change(document.body));
    render('/');
    expect(exit).not.toHaveBeenCalled();
    expect(document.fullscreenElement).toBe(document.body);
  });

  it('keeps Deck playback local to its column', () => {
    mockPanelRouter = { key: 'column' };
    render();
    const player = at('inline', true);
    toggle();
    expect(document.fullscreenElement).toBe(at('inline'));
    expect(player?.getAttribute('data-fullscreen')).toBe('true');
    toggle();
    expect(document.fullscreenElement).toBeNull();
  });

  it('handles Escape without re-entering on a later video', () => {
    render();
    const first = at('inline', true);
    toggle();
    act(() => change(null));
    expect(at('inline', true)).toBe(first);
    render('/watch/two', true, next);
    expect(at('inline', true)?.getAttribute('data-fullscreen')).toBe('false');
    expect(enter).toHaveBeenCalledTimes(1);
  });
});
