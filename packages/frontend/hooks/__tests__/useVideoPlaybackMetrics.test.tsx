import { createElement, type ComponentProps } from 'react';
import TestRenderer, { act } from 'react-test-renderer';
import { AppState } from 'react-native';
import type { VideoPlayer } from 'expo-video';
import { reportVideoPlayback } from '@/utils/feedTelemetry';
import { loadVideoPlaybackSession } from '@/utils/videoPlaybackSessionLoader';
import { useVideoPlaybackMetrics } from '../useVideoPlaybackMetrics';

jest.mock('@/utils/feedTelemetry', () => ({ reportVideoPlayback: jest.fn() }));
// Web's loader: the measurement arrives after the first hook renders. (Jest
// resolves the native loader, which has it from the start.)
jest.mock('@/utils/videoPlaybackSessionLoader', () => {
  let loaded: unknown;
  let loading: Promise<unknown> | undefined;
  return {
    loadedVideoPlaybackSession: () => loaded,
    loadVideoPlaybackSession: () => {
      loading ??= Promise.resolve().then(() => {
        loaded = jest.requireActual('@/utils/videoPlaybackSession');
        return loaded;
      });
      return loading;
    },
  };
});
const report = jest.mocked(reportVideoPlayback);

function fakePlayer() {
  const listeners = new Map<string, (payload: Record<string, unknown>) => void>();
  const player = {
    currentTime: 0,
    playing: true,
    playbackRate: 1,
    duration: 10,
    status: 'readyToPlay',
    addListener(event: string, listener: (payload: Record<string, unknown>) => void) {
      listeners.set(event, listener);
      return { remove: () => listeners.delete(event) };
    },
  };
  return {
    player,
    listeners,
    emit: (event: string, payload: Record<string, unknown> = {}) => listeners.get(event)?.(payload),
  };
}

function Player(props: Parameters<typeof useVideoPlaybackMetrics>[0]) {
  useVideoPlaybackMetrics(props);
  return null;
}

function startPlayer(player: ReturnType<typeof fakePlayer>['player']) {
  const base: ComponentProps<typeof Player> = {
    player: player as unknown as VideoPlayer,
    isActive: false,
    postId: 'post-a',
    surface: 'clips',
    screenFocused: true,
    sessionActive: false,
    feedDescriptor: 'videos',
    viewerId: 'viewer-a',
  };
  let renderer: TestRenderer.ReactTestRenderer;
  act(() => {
    renderer = TestRenderer.create(createElement(Player, base));
  });
  let props = base;
  return {
    render(changes: Partial<typeof props>) {
      props = { ...props, ...changes };
      act(() => renderer.update(createElement(Player, props)));
    },
    unmount: () => act(() => renderer.unmount()),
  };
}

// First in the file: the measurement module has not loaded yet.
describe('useVideoPlaybackMetrics before the measurement has loaded', () => {
  it("starts the selected video's session once the module loads", async () => {
    AppState.currentState = 'active';
    report.mockClear();
    let now = 0;
    const clock = jest.spyOn(performance, 'now').mockImplementation(() => now);
    const { player, listeners, emit } = fakePlayer();
    const surface = startPlayer(player);
    surface.render({ isActive: true, surface: 'watch' });
    expect(listeners.size).toBe(0);
    await act(async () => {
      await loadVideoPlaybackSession();
    });
    expect(listeners.size).toBeGreaterThan(0);
    now = 250;
    emit('timeUpdate', { currentTime: 0.25 });
    surface.unmount();
    expect(listeners.size).toBe(0);
    expect(report).toHaveBeenCalledWith(
      expect.objectContaining({ surface: 'watch', playedMs: 250, swipedAway: false }),
      'viewer-a',
    );
    clock.mockRestore();
  });
});

describe('useVideoPlaybackMetrics', () => {
  beforeAll(() => loadVideoPlaybackSession());
  const previousAppState = AppState.currentState;
  let now: number;
  beforeEach(() => {
    AppState.currentState = 'active';
    now = 0;
    report.mockClear();
    jest.spyOn(performance, 'now').mockImplementation(() => now);
  });
  afterEach(() => {
    AppState.currentState = previousAppState;
    jest.restoreAllMocks();
  });

  it('subscribes only to a selected authenticated clip and reports its swipe once', () => {
    const { player, listeners, emit } = fakePlayer();
    const surface = startPlayer(player);
    expect(listeners.size).toBe(0);
    surface.render({ viewerId: undefined, isActive: true });
    expect(listeners.size).toBe(0);
    surface.render({ viewerId: 'viewer-a' });
    now = 250;
    emit('timeUpdate', { currentTime: 0.25 });
    surface.render({ isActive: false });
    surface.unmount();
    expect(listeners.size).toBe(0);
    expect(report).toHaveBeenCalledTimes(1);
    expect(report.mock.calls[0]?.[0]).not.toHaveProperty('postUri');
    expect(report).toHaveBeenCalledWith(
      expect.objectContaining({ surface: 'clips', playedMs: 250, activeMs: 250, swipedAway: true }),
      'viewer-a',
    );
  });

  it('does not split an exposure on pause, buffer, source fallback or Picture-in-Picture', () => {
    const { player, emit } = fakePlayer();
    const surface = startPlayer(player);
    surface.render({ isActive: true });
    now = 250;
    emit('timeUpdate', { currentTime: 0.25 });
    emit('playingChange', { isPlaying: false });
    now = 5000;
    emit('statusChange', { status: 'loading' });
    emit('sourceChange');
    surface.render({
      sessionActive: true,
      ownsSession: true,
      isActive: false,
      screenFocused: false,
    });
    now = 5250;
    emit('timeUpdate', { currentTime: 0.5 });
    surface.render({
      sessionActive: false,
      ownsSession: false,
      isActive: true,
      screenFocused: true,
    });
    now = 5500;
    player.currentTime = 0.5;
    emit('statusChange', { status: 'readyToPlay' });
    emit('playingChange', { isPlaying: true });
    now = 5750;
    emit('timeUpdate', { currentTime: 0.75 });
    expect(report).not.toHaveBeenCalled();
    surface.render({ screenFocused: false });
    surface.unmount();
    expect(report).toHaveBeenCalledTimes(1);
    expect(report).toHaveBeenCalledWith(
      expect.objectContaining({
        surface: 'clips',
        playedMs: 500,
        activeMs: 500,
        swipedAway: false,
      }),
      'viewer-a',
    );
  });

  it('keeps a Watch exposure separate from Clips swipe attribution', () => {
    const { player } = fakePlayer();
    const surface = startPlayer(player);
    surface.render({ isActive: true, surface: 'watch' });
    surface.render({ isActive: false });
    surface.unmount();
    expect(report).toHaveBeenCalledTimes(1);
    expect(report).toHaveBeenCalledWith(
      expect.objectContaining({ surface: 'watch', swipedAway: false }),
      'viewer-a',
    );
  });
});
