import type React from 'react';
import TestRenderer, { act } from 'react-test-renderer';
import {
  AppState,
  PanResponder,
  type GestureResponderEvent,
  type LayoutChangeEvent,
  type PanResponderGestureState,
} from 'react-native';
import { reportVideoPlayback } from '@/utils/feedTelemetry';

/**
 * The reel's playhead lives in a shared value, not React state: `timeUpdate`
 * fires four times a second, and as state every tick re-rendered the whole
 * slide overlay just to move a 2px bar. These pin what the listener writes, and
 * that the buffer-ahead report and the event cadence it rides on still work.
 */

type Listener = (payload: Record<string, unknown>) => void;
const mockListeners = new Map<string, Listener>();

jest.mock('react-native-reanimated', () => ({
  // One object per mount, like the real hook — a new one per render would
  // reset the playhead the test is reading back.
  useSharedValue: (value: unknown) => {
    const { useState } = jest.requireActual<typeof import('react')>('react');
    const [shared] = useState(() => {
      const created = {
        value,
        get: () => created.value,
        set: (next: unknown) => {
          created.value = next;
        },
      };
      return created;
    });
    return shared;
  },
  // Evaluated on every call so a re-render reads the current value.
  useAnimatedStyle: (worklet: () => unknown) => worklet(),
  withSequence: (...args: unknown[]) => args[0],
  withTiming: (value: unknown) => value,
}));
jest.mock('expo', () => ({
  useEventListener: (_player: unknown, event: string, listener: Listener) => {
    mockListeners.set(event, listener);
  },
}));
jest.mock('expo-video', () => ({ VideoView: () => null }));
jest.mock('expo-keep-awake', () => ({
  activateKeepAwakeAsync: jest.fn(async () => {}),
  deactivateKeepAwake: jest.fn(async () => {}),
}));
jest.mock('@oxy.so/core/logger', () => ({
  createLogger: () => ({ error: jest.fn(), warn: jest.fn(), info: jest.fn(), debug: jest.fn() }),
}));
jest.mock('@oxy.so/bloom/video-playback', () => ({
  // The real per-player control, which applies the decision below to the player.
  useVideoPlaybackControl: jest.requireActual('@oxy.so/bloom/video-playback')
    .useVideoPlaybackControl,
  useVideoPlayback: () => ({
    shouldPlay: true,
    claimActive: () => {},
    reportVisibility: () => {},
  }),
}));
jest.mock('@/hooks/usePipAspectRatio', () => ({ usePipAspectRatio: () => undefined }));
jest.mock('@/utils/feedTelemetry', () => ({ reportVideoPlayback: jest.fn() }));

import {
  REEL_TIME_UPDATE_INTERVAL_S,
  useReelChrome,
  type ReelChromeParams,
} from '../useReelChrome';
import { loadVideoPlaybackSession } from '../useVideoPlaybackMetrics';

function fakePlayer(duration: number) {
  return {
    currentTime: 0,
    loop: true,
    muted: true,
    playing: false,
    status: 'readyToPlay' as const,
    timeUpdateEventInterval: 0,
    duration,
    bufferedPosition: 0,
    play: jest.fn(),
    pause: jest.fn(),
    seekBy: jest.fn(),
    replaceAsync: jest.fn(async () => {}),
    addListener: jest.fn(() => ({ remove: jest.fn() })),
    removeListener: jest.fn(),
  };
}

let latest: {
  progressStyle: { width?: string };
  onTrackLayout: ReturnType<typeof useReelChrome>['onTrackLayout'];
} | null = null;

function Harness({
  player,
  onBufferAhead,
  initialDurationSec,
  clipPlayback,
  onRegisterTransportSeek = () => () => {},
}: {
  player: object;
  onBufferAhead?: (seconds: number) => void;
  initialDurationSec?: number;
  clipPlayback?: ReelChromeParams['clipPlayback'];
  onRegisterTransportSeek?: ReelChromeParams['onRegisterTransportSeek'];
}) {
  latest = useReelChrome({
    player,
    restartOnActivate: true,
    postId: 'post-1',
    videoUrl: 'https://example.test/clip.mp4',
    posterUrl: undefined,
    initialDurationSec,
    clipPlayback,
    isActive: true,
    onBufferAhead,
    screenFocused: true,
    windowHeight: 800,
    muted: true,
    onMutedChange: () => {},
    onError: () => {},
    t: ((key: string) => key) as never,
    isLiked: false,
    onLikePost: () => {},
    ownsSession: false,
    sessionActive: false,
    sessionSource: undefined,
    onSessionStart: () => {},
    onSessionEnd: () => {},
    onRegisterTransportSeek,
  } as never) as never;
  return null;
}

function mount(props: React.ComponentProps<typeof Harness>) {
  let renderer: TestRenderer.ReactTestRenderer | null = null;
  act(() => {
    renderer = TestRenderer.create(<Harness {...props} />);
  });
  return renderer as unknown as TestRenderer.ReactTestRenderer;
}

function tick(currentTime: number) {
  act(() => {
    mockListeners.get('timeUpdate')?.({ currentTime });
  });
}

beforeEach(() => {
  mockListeners.clear();
  latest = null;
});

describe('the reel playhead', () => {
  // The playback measurement loads on demand; load it before the reels play.
  beforeAll(() => loadVideoPlaybackSession());

  it('raises an adopted player to the reel cadence, so the scrubber has events to follow', () => {
    const player = fakePlayer(20);
    mount({ player });
    expect(player.timeUpdateEventInterval).toBe(REEL_TIME_UPDATE_INTERVAL_S);
  });

  it('measures progress against the known duration', () => {
    const player = fakePlayer(0);
    const renderer = mount({ player, initialDurationSec: 40 });
    tick(10);
    // The style is derived from the shared value; re-render to read it back.
    act(() => renderer.update(<Harness player={player} initialDurationSec={40} />));
    expect(latest?.progressStyle.width).toBe('25%');
  });

  it('falls back to the player duration, and shows nothing when neither is known', () => {
    const withPlayerDuration = fakePlayer(50);
    const first = mount({ player: withPlayerDuration });
    tick(25);
    act(() => first.update(<Harness player={withPlayerDuration} />));
    expect(latest?.progressStyle.width).toBe('50%');

    const unknown = fakePlayer(0);
    const second = mount({ player: unknown });
    tick(5);
    act(() => second.update(<Harness player={unknown} />));
    expect(latest?.progressStyle.width).toBe('0%');
  });

  it('reports how much is buffered ahead of the playhead', () => {
    const player = fakePlayer(30);
    player.bufferedPosition = 12;
    const onBufferAhead = jest.fn();
    mount({ player, onBufferAhead });
    tick(4);
    expect(onBufferAhead).toHaveBeenCalledWith(8);
  });

  it('keeps transport and scrubber seeks out of measured Clips playback', () => {
    const previousAppState = AppState.currentState;
    AppState.currentState = 'active';
    const clock = jest.spyOn(performance, 'now').mockReturnValue(0);
    const responder = jest.spyOn(PanResponder, 'create');
    const playbackListeners = new Map<string, Listener>();
    const player = {
      ...fakePlayer(10),
      playing: true,
      playbackRate: 1,
      addListener(event: string, listener: Listener) {
        playbackListeners.set(event, listener);
        return { remove: () => playbackListeners.delete(event) };
      },
    };
    const registerSeek = jest.fn((_seek: (seconds: number) => void) => () => {});
    const renderer = mount({
      player,
      clipPlayback: { viewerId: 'viewer-a', feedDescriptor: 'following' },
      onRegisterTransportSeek: registerSeek,
    });
    const sample = (timeMs: number, position: number) => {
      clock.mockReturnValue(timeMs);
      player.currentTime = position;
      playbackListeners.get('timeUpdate')?.({ currentTime: position });
    };
    jest.mocked(reportVideoPlayback).mockClear();
    try {
      sample(250, 0.25);
      const seek = registerSeek.mock.lastCall?.[0];
      expect(seek).toBeDefined();
      seek?.(0.125);
      expect(player.seekBy).toHaveBeenCalledWith(0.125);
      sample(500, 0.625);
      sample(750, 0.875);

      const layout = { nativeEvent: { layout: { width: 100 } } } as LayoutChangeEvent;
      act(() => latest?.onTrackLayout(layout));
      const grant = responder.mock.lastCall?.[0].onPanResponderGrant;
      expect(grant).toBeDefined();
      const touch = { nativeEvent: { locationX: 10 } } as GestureResponderEvent;
      act(() => {
        grant?.(touch, {} as PanResponderGestureState);
      });
      expect(player.currentTime).toBe(1);
      sample(1000, 1.25);
      sample(1250, 1.5);
    } finally {
      act(() => renderer.unmount());
      AppState.currentState = previousAppState;
      clock.mockRestore();
      responder.mockRestore();
    }

    expect(reportVideoPlayback).toHaveBeenCalledTimes(1);
    expect(reportVideoPlayback).toHaveBeenCalledWith(
      expect.objectContaining({
        surface: 'clips',
        feedDescriptor: 'following',
        playedMs: 750,
        activeMs: 750,
      }),
      'viewer-a',
    );
  });
});
