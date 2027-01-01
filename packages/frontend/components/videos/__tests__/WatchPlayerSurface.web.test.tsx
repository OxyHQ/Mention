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
jest.mock('@oxy.so/bloom/app-shell', () => ({ useAppShellPanel: () => ({ active: true }) }));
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
    LazyWatchPlaybackVideo: ({ onPlaybackStart }: { onPlaybackStart?: () => void }) => {
      const stage = useWatchStage();
      return (
        <>
          <video
            data-testid="watch-player-controls"
            tabIndex={0}
            onPlaying={onPlaybackStart}
            data-fullscreen={stage.fullscreen}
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

const originalObserver = globalThis.IntersectionObserver;
const observe = jest.fn();
const disconnect = jest.fn();
let report: IntersectionObserverCallback;
let container: HTMLDivElement;
let root: ReturnType<typeof createRoot>;

beforeEach(() => {
  mockPreload.mockClear();
  mockPush.mockClear();
  mockPanelRouter = null;
  observe.mockClear();
  disconnect.mockClear();
  globalThis.IntersectionObserver = jest.fn((callback: IntersectionObserverCallback) => {
    report = callback;
    return { observe, disconnect } as unknown as IntersectionObserver;
  }) as unknown as typeof IntersectionObserver;
  container = document.createElement('div');
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  globalThis.IntersectionObserver = originalObserver;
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

function scrollPlayer(top: number, height: number, visible: number) {
  report(
    [
      {
        boundingClientRect: { top, bottom: top + height, height },
        rootBounds: { top: 0 },
        intersectionRatio: visible / height,
      } as IntersectionObserverEntry,
    ],
    {} as IntersectionObserver,
  );
}

it.each([480, 156, 112])(
  'docks a %ipx player before it loses playback and restores it once visible',
  (height) => {
    render();
    const player = at('inline', true);
    const show = (fraction: number) =>
      act(() => scrollPlayer((fraction - 1) * height, height, fraction * height));

    // A short viewport can crop the lower edge on mount. Stay inline at the top.
    act(() => scrollPlayer(8, height, height / 3));
    expect(at('inline', true)).toBe(player);
    show(0.75);
    expect(at('inline', true)).toBe(player);
    show(0.55);
    expect(at('dock', true)).toBe(player);
    show(0.15);
    expect(at('dock', true)).toBe(player);
    show(0.45);
    expect(at('dock', true)).toBe(player);
    show(0.7);
    expect(at('inline', true)).toBe(player);
    expect(globalThis.IntersectionObserver).toHaveBeenCalledWith(
      expect.any(Function),
      expect.objectContaining({ threshold: 0.6 }),
    );
  },
);

it('moves the original playing surface into the matching rail and back as the page scrolls', () => {
  render();
  const inline = at('inline');
  const player = at('inline', true);
  expect(player).toBeInstanceOf(HTMLVideoElement);
  expect(observe).toHaveBeenCalledWith(inline);
  act(() => scrollPlayer(-260, 300, 40));
  expect(at('dock', true)).toBe(player);
  expect(at('inline', true)).toBeNull();
  const scrollBack = jest.fn();
  if (!inline || !(player instanceof HTMLVideoElement)) throw new Error('Missing Watch player');
  Object.defineProperty(inline, 'scrollIntoView', { value: scrollBack });
  act(() => player.click());
  expect(scrollBack).toHaveBeenCalledWith({ block: 'center', inline: 'nearest' });
  expect(mockPush).not.toHaveBeenCalled();

  act(() => scrollPlayer(-90, 300, 210));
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
    const pending = report;
    toggle();
    act(() => {
      pending(
        [
          {
            boundingClientRect: { top: -340, bottom: -40 },
            intersectionRatio: 0,
          } as IntersectionObserverEntry,
        ],
        {} as IntersectionObserver,
      );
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
