import type React from 'react';
import TestRenderer, { act } from 'react-test-renderer';

/**
 * The reel's playhead lives in a shared value, not React state: `timeUpdate`
 * fires four times a second, and as state every tick re-rendered the whole
 * slide overlay just to move a 2px bar. These pin what the listener writes, and
 * that the buffer-ahead report and the event cadence it rides on still work.
 */

type Listener = (payload: Record<string, unknown>) => void;
const mockListeners = new Map<string, Listener>();
const mockRender = jest.fn();
const mockWrite = jest.fn();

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
          mockWrite(next);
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

import { REEL_TIME_UPDATE_INTERVAL_S, useReelChrome } from '../useReelChrome';

function fakePlayer(duration: number) {
  return {
    currentTime: 0,
    loop: true,
    muted: true,
    playing: false,
    status: 'readyToPlay' as const,
    timeUpdateEventInterval: 0,
    get duration() {
      return duration;
    },
    get bufferedPosition() {
      // A synchronous native read could already describe a later position.
      return 99;
    },
    play: jest.fn(),
    pause: jest.fn(),
    seekBy: jest.fn(),
    replaceAsync: jest.fn(async () => {}),
    addListener: jest.fn(() => ({ remove: jest.fn() })),
    removeListener: jest.fn(),
  };
}

let latest: { progressStyle: { width?: string } } | null = null;

function Harness({
  player,
  onBufferAhead,
  initialDurationSec,
  isActive = true,
  screenFocused = true,
  ownsSession = false,
  sessionActive = false,
  restartOnActivate = true,
}: {
  player: object;
  onBufferAhead?: (seconds: number) => void;
  initialDurationSec?: number;
  isActive?: boolean;
  screenFocused?: boolean;
  ownsSession?: boolean;
  sessionActive?: boolean;
  restartOnActivate?: boolean;
}) {
  mockRender();
  latest = useReelChrome({
    player,
    restartOnActivate,
    postId: 'post-1',
    videoUrl: 'https://example.test/clip.mp4',
    posterUrl: undefined,
    initialDurationSec,
    isActive,
    onBufferAhead,
    screenFocused,
    windowHeight: 800,
    muted: true,
    onMutedChange: () => {},
    onError: () => {},
    t: ((key: string) => key) as never,
    isLiked: false,
    onLikePost: () => {},
    ownsSession,
    sessionActive,
    sessionSource: undefined,
    onSessionStart: () => {},
    onSessionEnd: () => {},
    onRegisterTransportSeek: () => () => {},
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

function tick(currentTime: number, bufferedPosition?: number) {
  act(() => {
    mockListeners.get('timeUpdate')?.({ currentTime, bufferedPosition });
  });
}

beforeEach(() => {
  mockListeners.clear();
  mockRender.mockClear();
  mockWrite.mockClear();
  latest = null;
});

describe('the reel playhead', () => {
  it('raises an adopted player to the reel cadence, so the scrubber has events to follow', () => {
    const player = fakePlayer(20);
    mount({ player, restartOnActivate: false });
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

  it('uses the buffer and playhead of the same tick without native reads or renders', () => {
    const player = fakePlayer(30);
    const readBuffer = jest.spyOn(player, 'bufferedPosition', 'get');
    const readDuration = jest.spyOn(player, 'duration', 'get');
    const onBufferAhead = jest.fn();
    mount({ player, initialDurationSec: 30, onBufferAhead });
    mockRender.mockClear();
    // Ten seconds at the reel cadence.
    for (let t = 0; t < 10; t += REEL_TIME_UPDATE_INTERVAL_S) tick(t, t + 8);
    expect(readBuffer).not.toHaveBeenCalled();
    expect(readDuration).not.toHaveBeenCalled();
    expect(mockRender).not.toHaveBeenCalled();
    expect(onBufferAhead).toHaveBeenCalledTimes(40);
    expect(onBufferAhead).toHaveBeenLastCalledWith(8);
  });

  it('ignores unavailable buffer data and advances the playhead independently', () => {
    const player = fakePlayer(20);
    const onBufferAhead = jest.fn();
    mount({ player, initialDurationSec: 20, onBufferAhead });
    for (const value of [undefined, -1, Infinity, NaN]) tick(5, value);
    tick(NaN, 15);
    tick(-1, 15);
    expect(onBufferAhead).not.toHaveBeenCalled();
    expect(mockWrite).toHaveBeenLastCalledWith(0.25);
    tick(6, 0);
    expect(onBufferAhead).toHaveBeenCalledWith(0);
  });

  it('stops only the clock under another screen and ignores stale ticks until refocused', () => {
    const player = fakePlayer(20);
    const readDuration = jest.spyOn(player, 'duration', 'get');
    const onBufferAhead = jest.fn();
    const props = { player, onBufferAhead };
    const renderer = mount({ ...props, screenFocused: false });
    mockRender.mockClear();
    for (let i = 0; i < 40; i++) tick(4, 12);
    expect(readDuration).not.toHaveBeenCalled();
    expect(onBufferAhead).not.toHaveBeenCalled();
    expect(mockWrite).not.toHaveBeenCalled();
    expect(mockRender).not.toHaveBeenCalled();
    expect(player.timeUpdateEventInterval).toBe(0);
    act(() => renderer.update(<Harness {...props} />));
    expect(player.timeUpdateEventInterval).toBe(REEL_TIME_UPDATE_INTERVAL_S);
    tick(4, 12);
    expect(onBufferAhead).toHaveBeenCalledWith(8);
    expect(readDuration).toHaveBeenCalledTimes(1);
    expect(mockWrite).toHaveBeenLastCalledWith(0.2);
    act(() => renderer.update(<Harness {...props} isActive={false} />));
    expect(player.timeUpdateEventInterval).toBe(0);
    tick(6, 14);
    expect(mockWrite).toHaveBeenLastCalledWith(0);
    expect(onBufferAhead).toHaveBeenCalledTimes(1);
    expect(player.replaceAsync).not.toHaveBeenCalled();
  });

  it('keeps the PiP owner ticking while the pager selects a neighbour, without arming that row', () => {
    const player = fakePlayer(20);
    const onBufferAhead = jest.fn();
    const props = { player, onBufferAhead, sessionActive: true, initialDurationSec: 20 };
    const renderer = mount({ ...props, screenFocused: false, isActive: false, ownsSession: true });
    expect(player.timeUpdateEventInterval).toBe(REEL_TIME_UPDATE_INTERVAL_S);
    tick(10, 18);
    expect(mockWrite).toHaveBeenLastCalledWith(0.5);
    act(() => renderer.update(<Harness {...props} />));
    expect(player.timeUpdateEventInterval).toBe(0);
    tick(4, 18);
    expect(onBufferAhead).not.toHaveBeenCalled();
  });

  it('leaves the cadence and position of a shared feed player alone while covered', () => {
    const player = fakePlayer(20);
    player.currentTime = 6;
    const props = { player, restartOnActivate: false, onBufferAhead: jest.fn() };
    const renderer = mount(props);
    act(() => renderer.update(<Harness {...props} screenFocused={false} />));
    tick(6, 14);
    expect(player.timeUpdateEventInterval).toBe(REEL_TIME_UPDATE_INTERVAL_S);
    expect(player.currentTime).toBe(6);
    expect(props.onBufferAhead).not.toHaveBeenCalled();
    expect(mockWrite).not.toHaveBeenCalled();
  });
});
