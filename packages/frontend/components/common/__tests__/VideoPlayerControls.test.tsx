import TestRenderer, { act } from 'react-test-renderer';
import { Platform, View } from 'react-native';
import { PlayButton } from '@oxy.so/bloom/media-controls';
import { VideoControls } from '@oxy.so/bloom/video-controls';
import VideoPlayer from '../VideoPlayer';
import { WatchControls } from '@/components/videos/WatchControls';
import { PlaybackVideoView } from '../PlaybackVideoView';
import { WatchPlaybackVideo } from '@/components/videos/WatchPlaybackVideo';
import { usePublishWatchQueue } from '@/components/videos/watchQueue';
import { videoConsentKey } from '@/components/videos/videoWarning';

type Listener = (
  payload:
    | { isPlaying: boolean }
    | { duration: number }
    | { status: string }
    | { currentTime: number; bufferedPosition?: number },
) => void;
const mockListeners = new Map<string, Set<Listener>>();
const mockPlaybackReads = jest.fn();
const mockReadBuffer = jest.fn(() => 99);
const mockToggleMuted = jest.fn();
let mockMuted = true;
const mockRelease = jest.fn();
const mockClaim = jest.fn((_owner: object, _pause: () => void) => mockRelease);
const mockReadVariants = jest.fn(() => [
  { size: { width: 640, height: 360 }, bitrate: 360_000 },
  { size: { width: 1280, height: 720 }, bitrate: 1_280_000 },
]);
const mockPlayer = {
  playing: false,
  muted: false,
  loop: false,
  volume: 1,
  currentTime: 0,
  playbackRate: 1,
  maxResolution: null as null | { width: number; height: number },
  get bufferedPosition() {
    return mockReadBuffer();
  },
  get availableVideoTracks() {
    return mockReadVariants();
  },
  duration: 0,
  timeUpdateEventInterval: 0,
  play: jest.fn(),
  pause: jest.fn(),
  addListener(event: string, listener: Listener) {
    const listeners = mockListeners.get(event) ?? new Set<Listener>();
    listeners.add(listener);
    mockListeners.set(event, listeners);
    return { remove: () => listeners.delete(listener) };
  },
};

jest.mock('expo-video', () => ({
  useVideoPlayer: () => mockPlayer,
}));
jest.mock('expo', () => {
  const React = jest.requireActual<typeof import('react')>('react');
  const useEventListener = (player: typeof mockPlayer, event: string, listener: Listener) => {
    const current = React.useRef(listener);
    current.current = listener;
    React.useEffect(() => {
      const subscription = player.addListener(event, (value) => current.current(value));
      return () => {
        subscription.remove();
      };
    }, [player, event]);
  };
  return {
    useEventListener,
    useEvent: (player: typeof mockPlayer, event: string, initial: { isPlaying: boolean }) => {
      const [state, setState] = React.useState(initial);
      useEventListener(player, event, (value) => {
        if ('isPlaying' in value) setState(value);
      });
      return state;
    },
  };
});
jest.mock('@oxy.so/bloom/styles', () => ({ tokens: { hitSlop: { md: 8 } } }));
jest.mock('@oxy.so/bloom/media-controls', () => ({ PlayButton: () => null }));
jest.mock('@oxy.so/bloom/video-controls', () => ({ VideoControls: () => null }));
jest.mock('@/lib/playbackSession', () => ({
  playbackSession: {
    subscribe: () => () => {},
    hasOther: () => false,
    claim: (owner: object, pause: () => void) => mockClaim(owner, pause),
  },
}));
jest.mock('@/components/videos/watchStage', () => ({
  useWatchStage: () => ({ fullscreen: false, change: jest.fn() }),
}));
jest.mock('@/lib/navigation/router', () => ({ useRouter: () => ({ push: jest.fn() }) }));
jest.mock('@/components/videos/WatchCaptions', () => ({ WatchCaptions: () => null }));
jest.mock('@/components/videos/useWatchProgress', () => ({
  useWatchProgress: () => ({ report: jest.fn() }),
}));
jest.mock('@/utils/storage', () => ({ Storage: { get: async () => null, set: jest.fn() } }));
jest.mock('@oxy.so/bloom/media-flight', () => ({ MediaFlightHost: () => null }));
jest.mock('@oxy.so/bloom/video-playback', () => ({
  useVideoPlayback: (options: unknown) => {
    mockPlaybackReads(options);
    return { shouldPlay: true, claimActive: jest.fn() };
  },
  useVideoPlaybackControl: () => true,
}));
jest.mock('@oxy.so/bloom/icons', () => ({
  RiExpandDiagonalSLine: () => null,
  RiReplay10Line: () => null,
  RiForward10Line: () => null,
  OxyVolumeMute: () => null,
  RiVolumeUpLine: () => null,
}));
jest.mock('expo-image', () => ({ Image: () => null }));
jest.mock('expo-linear-gradient', () => ({ LinearGradient: () => null }));
jest.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
jest.mock('@/stores/videoMuteStore', () => ({
  useVideoMuteStore: (
    selector: (state: { isMuted: boolean; toggleMuted: typeof mockToggleMuted }) => unknown,
  ) => selector({ isMuted: mockMuted, toggleMuted: mockToggleMuted }),
}));
jest.mock('../PlaybackVideoView', () => ({ PlaybackVideoView: () => null }));
jest.mock('@/lib/hlsPlayback', () => ({ needsJsHlsDecoder: () => false }));

const SOURCE = 'https://media.example.test/video.mp4';
const tick = (currentTime: number, bufferedPosition?: number) =>
  act(() => {
    for (const listener of mockListeners.get('timeUpdate') ?? []) {
      listener({ currentTime, bufferedPosition });
    }
  });
const emitPlaying = (isPlaying: boolean) => {
  mockPlayer.playing = isPlaying;
  act(() => {
    for (const listener of mockListeners.get('playingChange') ?? []) listener({ isPlaying });
  });
};

beforeEach(() => {
  jest.useFakeTimers();
  mockMuted = true;
  mockListeners.clear();
  mockPlayer.playing = false;
  mockPlayer.currentTime = 0;
  mockPlayer.duration = 0;
  mockPlayer.maxResolution = null;
  mockPlayer.loop = false;
  mockPlayer.volume = 1;
  mockReadVariants.mockClear();
  mockReadBuffer.mockClear();
  mockClaim.mockClear();
  mockRelease.mockClear();
  mockPlayer.play.mockClear();
  mockPlayer.pause.mockClear();
  mockPlaybackReads.mockClear();
});
afterEach(() => {
  jest.useRealTimers();
});

it.each(['preview', 'gif'] as const)(
  '%s playback does not create a hidden-controls timer or later re-render',
  (mode) => {
    let renderer!: TestRenderer.ReactTestRenderer;
    act(() => {
      renderer = TestRenderer.create(
        <VideoPlayer
          src={SOURCE}
          {...(mode === 'preview' ? { onPress: jest.fn() } : { gif: true })}
        />,
      );
    });
    try {
      const baselineTimers = jest.getTimerCount();
      emitPlaying(true);
      const rendersAfterPlaying = mockPlaybackReads.mock.calls.length;
      tick(1, 8);
      tick(1, 10);
      expect(jest.getTimerCount()).toBe(baselineTimers);
      act(() => jest.advanceTimersByTime(3000));
      expect(mockPlaybackReads).toHaveBeenCalledTimes(rendersAfterPlaying);
    } finally {
      act(() => renderer.unmount());
    }
  },
);

it.each(['preview', 'gif'] as const)(
  'full controls hide while playing and switching to %s cancels the timer',
  (mode) => {
    let renderer!: TestRenderer.ReactTestRenderer;
    act(() => {
      renderer = TestRenderer.create(<VideoPlayer src={SOURCE} />);
    });
    try {
      const baselineTimers = jest.getTimerCount();
      expect(renderer.root.findAllByType(PlayButton)).toHaveLength(1);
      emitPlaying(true);
      expect(jest.getTimerCount()).toBe(baselineTimers + 1);
      act(() => jest.advanceTimersByTime(1000));
      emitPlaying(false);
      emitPlaying(true);
      expect(jest.getTimerCount()).toBe(baselineTimers + 1);
      act(() => jest.advanceTimersByTime(2999));
      expect(renderer.root.findAllByType(PlayButton)).toHaveLength(1);
      act(() => jest.advanceTimersByTime(1));
      expect(renderer.root.findAllByType(PlayButton)).toHaveLength(0);

      const pressTargets = renderer.root.findAll(
        (node) => typeof node.props.onPress === 'function',
      );
      expect(pressTargets.length).toBeGreaterThan(0);
      act(() => pressTargets[pressTargets.length - 1]?.props.onPress());
      expect(renderer.root.findAllByType(PlayButton)).toHaveLength(1);
      expect(jest.getTimerCount()).toBe(baselineTimers + 1);
      act(() => jest.advanceTimersByTime(3000));
      expect(renderer.root.findAllByType(PlayButton)).toHaveLength(0);

      emitPlaying(false);
      emitPlaying(true);
      expect(jest.getTimerCount()).toBe(baselineTimers + 1);
      act(() =>
        renderer.update(
          <VideoPlayer
            src={SOURCE}
            {...(mode === 'preview' ? { onPress: jest.fn() } : { gif: true })}
          />,
        ),
      );
      expect(jest.getTimerCount()).toBe(baselineTimers);
    } finally {
      act(() => renderer.unmount());
    }
  },
);

it('pausing cancels the hide timer and resuming schedules only one', () => {
  let renderer!: TestRenderer.ReactTestRenderer;
  act(() => {
    renderer = TestRenderer.create(<VideoPlayer src={SOURCE} />);
  });
  try {
    const baselineTimers = jest.getTimerCount();
    emitPlaying(true);
    expect(jest.getTimerCount()).toBe(baselineTimers + 1);
    act(() => renderer.root.findByType(PlayButton).props.onPress());
    expect(mockPlayer.pause).toHaveBeenCalledTimes(1);
    expect(jest.getTimerCount()).toBe(baselineTimers);
    emitPlaying(false);
    act(() => renderer.root.findByType(PlayButton).props.onPress());
    expect(mockPlayer.play).toHaveBeenCalledTimes(1);
    expect(jest.getTimerCount()).toBe(baselineTimers + 1);
    emitPlaying(true);
    expect(jest.getTimerCount()).toBe(baselineTimers + 1);
  } finally {
    act(() => renderer.unmount());
  }
});

it('an external pause preserves the already scheduled controls deadline', () => {
  let renderer!: TestRenderer.ReactTestRenderer;
  act(() => {
    renderer = TestRenderer.create(<VideoPlayer src={SOURCE} />);
  });
  try {
    const baselineTimers = jest.getTimerCount();
    emitPlaying(true);
    act(() => jest.advanceTimersByTime(1000));
    emitPlaying(false);
    expect(jest.getTimerCount()).toBe(baselineTimers + 1);
    act(() => jest.advanceTimersByTime(2000));
    expect(renderer.root.findAllByType(PlayButton)).toHaveLength(0);
    expect(jest.getTimerCount()).toBe(baselineTimers);
  } finally {
    act(() => renderer.unmount());
  }
});

it('clears a pending hide timer on unmount', () => {
  let renderer!: TestRenderer.ReactTestRenderer;
  act(() => {
    renderer = TestRenderer.create(<VideoPlayer src={SOURCE} />);
  });
  const baselineTimers = jest.getTimerCount();
  emitPlaying(true);
  expect(jest.getTimerCount()).toBe(baselineTimers + 1);
  act(() => renderer.unmount());
  expect(jest.getTimerCount()).toBe(baselineTimers);
});

it.each(['preview', 'gif'] as const)(
  'entering full controls from a playing %s starts a fresh hide timer',
  (mode) => {
    let renderer!: TestRenderer.ReactTestRenderer;
    act(() => {
      renderer = TestRenderer.create(
        <VideoPlayer
          src={SOURCE}
          {...(mode === 'preview' ? { onPress: jest.fn() } : { gif: true })}
        />,
      );
    });
    try {
      emitPlaying(true);
      act(() => jest.advanceTimersByTime(2500));
      act(() => renderer.update(<VideoPlayer src={SOURCE} />));
      expect(renderer.root.findAllByType(PlayButton)).toHaveLength(1);
      act(() => jest.advanceTimersByTime(500));
      expect(renderer.root.findAllByType(PlayButton)).toHaveLength(1);
      act(() => jest.advanceTimersByTime(2500));
      expect(renderer.root.findAllByType(PlayButton)).toHaveLength(0);
    } finally {
      act(() => renderer.unmount());
    }
  },
);

it('only gives a confirmed web PiP owner the playback slot and honours system pauses', () => {
  const platform = jest.replaceProperty(Platform, 'OS', 'web');
  mockMuted = false;
  let renderer!: TestRenderer.ReactTestRenderer;
  const watch = (allowed: boolean) => (
    <WatchPlaybackVideo video={{ source: SOURCE }} allowPictureInPicture={allowed} />
  );
  act(() => {
    renderer = TestRenderer.create(watch(true));
  });
  const status = () => renderer.root.findByType(WatchControls).props.state.pictureInPicture;
  const controls = () => renderer.root.findByType(VideoControls).props;
  try {
    emitPlaying(true);
    expect(mockClaim).not.toHaveBeenCalled();
    expect(controls().pictureInPicture).toBe(false);
    act(() => status().onChange(true));
    expect(mockPlaybackReads).toHaveBeenLastCalledWith(
      expect.objectContaining({ ownsSession: true }),
    );
    expect(controls().pictureInPicture).toBe(true);
    expect(mockClaim).toHaveBeenCalledTimes(1);
    tick(1, 8);
    expect(mockClaim).toHaveBeenCalledTimes(1);
    emitPlaying(false);
    expect(mockRelease).toHaveBeenCalledTimes(1);
    emitPlaying(true);
    expect(mockClaim).toHaveBeenCalledTimes(2);
    act(() => renderer.update(watch(false)));
    expect(status()).toBeUndefined();
    expect(mockPlaybackReads.mock.calls.at(-1)?.[0].ownsSession).toBeFalsy();
    expect(mockPlayer.play).not.toHaveBeenCalled();
    expect(mockPlayer.pause).not.toHaveBeenCalled();
  } finally {
    act(() => renderer.unmount());
    platform.restore();
  }
});

it.each(['web', 'ios', 'android'] as const)(
  'keeps PiP off previews and non-eligible surfaces on %s',
  (os) => {
    const platform = jest.replaceProperty(Platform, 'OS', os);
    let renderer!: TestRenderer.ReactTestRenderer;
    const mount = (changes: Partial<React.ComponentProps<typeof VideoPlayer>>) => (
      <VideoPlayer
        src={SOURCE}
        pictureInPicture={{ active: true, onChange: jest.fn() }}
        renderControls={(_, render) => render(<View />)}
        {...changes}
      />
    );
    act(() => {
      renderer = TestRenderer.create(mount({}));
    });
    const allowed = () => renderer.root.findByType(PlaybackVideoView).props.allowsPictureInPicture;
    try {
      expect(allowed()).toBe(os === 'web');
      for (const changes of [
        { gif: true },
        { onPress: jest.fn() },
        { concealed: true },
        { pictureInPicture: undefined },
      ]) {
        act(() => renderer.update(mount(changes)));
        expect(allowed()).toBe(false);
        expect(mockPlaybackReads.mock.calls.at(-1)?.[0].ownsSession).toBeFalsy();
      }
    } finally {
      act(() => renderer.unmount());
      platform.restore();
    }
  },
);

it('seeks within the video and changes the decoder speed, volume and loop from Watch', () => {
  let renderer!: TestRenderer.ReactTestRenderer;
  mockPlayer.currentTime = 5;
  mockPlayer.playbackRate = 1;
  act(() => {
    renderer = TestRenderer.create(<WatchPlaybackVideo video={{ source: SOURCE }} />);
  });
  const controls = () => renderer.root.findByType(VideoControls).props;
  try {
    act(() => {
      for (const listener of mockListeners.get('sourceLoad') ?? []) listener({ duration: 120 });
    });
    expect(controls().duration).toBe(120);
    expect(controls().labels.seek).toBe('videos.playbackPosition');
    act(() => controls().onSeek(-5));
    expect(mockPlayer.currentTime).toBe(0);
    act(() => controls().onSeek(10));
    expect(mockPlayer.currentTime).toBe(10);
    act(() => controls().onSeek(Infinity));
    expect(mockPlayer.currentTime).toBe(10);
    act(() => controls().onSeek(130));
    expect(mockPlayer.currentTime).toBe(120);
    act(() => controls().onPlaybackRateChange(1.25));
    expect(mockPlayer.playbackRate).toBe(1.25);
    act(() => controls().onVolumeChange(0.35));
    expect(mockPlayer.volume).toBe(0.35);
    expect(controls().volume).toBe(0.35);
    act(() => controls().onLoopChange(true));
    expect(mockPlayer.loop).toBe(true);
    expect(controls().loop).toBe(true);
  } finally {
    act(() => renderer.unmount());
  }
});

it('updates the clock without re-reading native track arrays or rebuilding menu callbacks', () => {
  let renderer!: TestRenderer.ReactTestRenderer;
  act(() => {
    renderer = TestRenderer.create(<WatchPlaybackVideo video={{ source: SOURCE }} />);
  });
  const controls = () => renderer.root.findByType(VideoControls).props;
  try {
    expect(mockReadVariants).toHaveBeenCalledTimes(1);
    expect(controls().quality.selected).toBeNull();
    act(() => {
      for (const listener of mockListeners.get('sourceLoad') ?? []) listener({ duration: 120 });
    });
    const previous = controls();
    const reads = mockReadVariants.mock.calls.length;
    expect(previous.quality.options).toEqual([
      { id: '1', height: 720, label: '720p' },
      { id: '0', height: 360, label: '360p' },
    ]);
    expect(mockListeners.get('timeUpdate')?.size).toBe(1);
    for (let n = 1; n <= 40; n++) tick(n / 4, 15 + n / 4);
    expect(mockReadBuffer).not.toHaveBeenCalled();
    expect(controls().currentTime).toBe(10);
    expect(controls().buffered).toBe(25);
    expect(mockReadVariants).toHaveBeenCalledTimes(reads);
    expect(controls().quality).toBe(previous.quality);
    expect(controls().onPlaybackRateChange).toBe(previous.onPlaybackRateChange);
    expect(controls().onVolumeChange).toBe(previous.onVolumeChange);
    expect(controls().onLoopChange).toBe(previous.onLoopChange);
    expect(controls().onSeek).toBe(previous.onSeek);
    expect(controls().onFullscreenChange).toBe(previous.onFullscreenChange);
    act(() => controls().quality.onChange('1'));
    expect(mockPlayer.maxResolution).toEqual({ width: 1280, height: 720 });
    expect(controls().quality.selected).toBe('1');
    act(() => controls().quality.onChange(null));
    expect(mockPlayer.maxResolution).toBeNull();
    act(() => {
      for (const listener of mockListeners.get('videoTrackChange') ?? [])
        listener({ duration: 120 });
    });
    expect(mockReadVariants).toHaveBeenCalledTimes(reads + 1);
  } finally {
    act(() => renderer.unmount());
  }
});

it('keeps Watch buffering in sync with the stream and protects an optimistic seek', () => {
  const stream = { source: 'https://media.example.test/stream.m3u8', fallbackSource: SOURCE };
  let renderer!: TestRenderer.ReactTestRenderer;
  act(() => {
    renderer = TestRenderer.create(<WatchPlaybackVideo video={stream} />);
  });
  const controls = () => renderer.root.findByType(VideoControls).props;
  try {
    expect(controls().buffered).toBeUndefined();
    tick(8, 24);
    expect(controls().buffered).toBe(24);
    tick(8, 32);
    act(() => renderer.update(<WatchPlaybackVideo video={{ ...stream }} />));
    expect(controls().buffered).toBe(32);
    act(() => {
      for (const listener of mockListeners.get('sourceLoad') ?? []) listener({ duration: 120 });
    });
    act(() => controls().onSeek(15));
    tick(8, 25);
    expect(controls().currentTime).toBe(15);
    expect(controls().buffered).toBe(32);
    act(() => controls().onSeek(60));
    tick(16, 40);
    expect(controls().currentTime).toBe(60);
    expect(controls().buffered).toBeUndefined();
    act(() => jest.advanceTimersByTime(300));
    tick(61, 74);
    expect(controls().currentTime).toBe(61);
    expect(controls().buffered).toBe(74);
    tick(NaN, 0);
    expect(controls().buffered).toBe(74);
    act(() => {
      for (const listener of mockListeners.get('statusChange') ?? []) listener({ status: 'error' });
    });
    expect(controls().buffered).toBeUndefined();
    tick(61, 70);
    expect(controls().buffered).toBe(70);
    act(() => renderer.update(<WatchPlaybackVideo video={{ source: 'next.mp4' }} />));
    expect(controls().currentTime).toBe(0);
    expect(controls().buffered).toBeUndefined();
    expect(mockReadBuffer).not.toHaveBeenCalled();
  } finally {
    act(() => renderer.unmount());
  }
});

it('reports an empty buffer or no estimate without synchronous reads for missing stream data', () => {
  let renderer!: TestRenderer.ReactTestRenderer;
  act(() => {
    renderer = TestRenderer.create(<WatchPlaybackVideo video={{ source: SOURCE }} />);
  });
  const controls = () => renderer.root.findByType(VideoControls).props;
  try {
    tick(10, 0);
    expect(controls().buffered).toBe(0);
    for (const missing of [undefined, NaN, Infinity, -1]) {
      tick(11, 45);
      tick(12, missing);
      expect(controls().buffered).toBeUndefined();
      expect(controls().currentTime).toBe(12);
    }
    expect(mockReadBuffer).not.toHaveBeenCalled();
  } finally {
    act(() => renderer.unmount());
  }
});

it('claims the audible session only on an explicit unmute, then yields when another player takes it', () => {
  let renderer!: TestRenderer.ReactTestRenderer;
  act(() => {
    renderer = TestRenderer.create(<WatchPlaybackVideo video={{ source: SOURCE }} />);
  });
  const controls = () => renderer.root.findByType(VideoControls).props;
  try {
    emitPlaying(true);
    expect(mockClaim).not.toHaveBeenCalled();
    act(() => controls().onMutedChange(false));
    expect(mockClaim).toHaveBeenCalledTimes(1);
    act(() => mockClaim.mock.calls[0][1]());
    expect(mockPlayer.pause).toHaveBeenCalledTimes(1);
    emitPlaying(false);
    expect(mockRelease).toHaveBeenCalledTimes(1);
  } finally {
    act(() => renderer.unmount());
  }
  expect(mockRelease).toHaveBeenCalledTimes(1);
});

it('withdraws next-video navigation while the route is inactive without replacing the decoder', () => {
  const next = [{ id: 'next', mediaIndex: 1, title: 'Next video' }];
  const video = { source: SOURCE, media: { queueKey: videoConsentKey('current', 'viewer') } };
  function Detail({ active }: { active: boolean }) {
    usePublishWatchQueue('current', 'viewer', next);
    return <WatchPlaybackVideo video={video} allowAdvance={active} />;
  }
  let renderer!: TestRenderer.ReactTestRenderer;
  act(() => {
    renderer = TestRenderer.create(<Detail active />);
  });
  try {
    const player = renderer.root.findByType(VideoControls);
    const controls = () => renderer.root.findByType(VideoControls).props;
    expect(controls().suggestions).toEqual(next);
    expect(controls().onSuggestionPress).toBeDefined();
    act(() => renderer.update(<Detail active={false} />));
    expect(controls().suggestions).toBeUndefined();
    expect(controls().onSuggestionPress).toBeUndefined();
    expect(renderer.root.findByType(VideoControls)).toBe(player);
  } finally {
    act(() => renderer.unmount());
  }
});

function mountTimeline() {
  let renderer!: TestRenderer.ReactTestRenderer;
  act(() => {
    renderer = TestRenderer.create(<VideoPlayer src={SOURCE} />);
  });
  const bar = () => renderer.root.findAllByProps({ accessibilityRole: 'adjustable' })[0].props;
  return {
    load: (duration: number) =>
      act(() => {
        for (const listener of mockListeners.get('sourceLoad') ?? []) listener({ duration });
      }),
    layout: (width: number) => act(() => bar().onLayout({ nativeEvent: { layout: { width } } })),
    press: (nativeEvent: object, rect?: { left: number; width: number }) =>
      act(() =>
        bar().onPress({
          nativeEvent,
          currentTarget: rect && { getBoundingClientRect: () => rect },
        }),
      ),
    position: () => bar().accessibilityValue.now,
    key: (key: string) => {
      const preventDefault = jest.fn();
      act(() =>
        bar().onKeyDown({ nativeEvent: { key }, preventDefault, stopPropagation: jest.fn() }),
      );
      return preventDefault.mock.calls.length > 0;
    },
    ariaPosition: () => bar()['aria-valuenow'],
    increment: () =>
      act(() => bar().onAccessibilityAction({ nativeEvent: { actionName: 'increment' } })),
    unmount: () => act(() => renderer.unmount()),
  };
}

it('seeks by the released web click or native touch and ignores stale time updates during settling', () => {
  const timeline = mountTimeline();
  try {
    timeline.load(120);
    timeline.press({ clientX: 160 }, { left: 60, width: 400 });
    expect(mockPlayer.currentTime).toBe(30);
    expect(timeline.position()).toBe(30);
    tick(8);
    expect(timeline.position()).toBe(30);
    act(() => jest.advanceTimersByTime(300));
    tick(31);
    tick(NaN);
    expect(timeline.position()).toBe(31);
    timeline.layout(240);
    timeline.press({ locationX: 180 });
    expect(mockPlayer.currentTime).toBe(90);
    timeline.press({ locationX: -10 });
    expect(mockPlayer.currentTime).toBe(0);
    timeline.press({ locationX: 241 });
    expect(mockPlayer.currentTime).toBe(120);
    timeline.press({ offsetX: 120 });
    expect(mockPlayer.currentTime).toBe(60);
  } finally {
    timeline.unmount();
  }
});

it('ignores missing or non-finite geometry, time and duration, then accepts the next valid seek', () => {
  const timeline = mountTimeline();
  try {
    mockPlayer.currentTime = 17;
    timeline.load(100);
    for (const width of [0, -1, NaN, Infinity]) {
      timeline.layout(width);
      timeline.press({ locationX: 40 });
      timeline.press({ clientX: 80 }, { left: 40, width });
      expect(mockPlayer.currentTime).toBe(17);
    }
    timeline.layout(100);
    for (const x of [undefined, NaN, Infinity, -Infinity]) {
      timeline.press({ locationX: x });
      timeline.press({ clientX: x }, { left: 40, width: 100 });
      expect(mockPlayer.currentTime).toBe(17);
    }
    for (const duration of [0, -1, NaN, Infinity]) {
      timeline.load(duration);
      timeline.press({ locationX: 80 });
      timeline.increment();
      expect(mockPlayer.currentTime).toBe(17);
    }
    timeline.load(100);
    mockPlayer.currentTime = NaN;
    timeline.increment();
    expect(mockPlayer.currentTime).toBeNaN();
    timeline.press({ locationX: 35 });
    expect(mockPlayer.currentTime).toBe(35);
  } finally {
    timeline.unmount();
  }
});

it('keeps keyboard navigation and the web slider value in sync without consuming unrelated keys', () => {
  const platform = jest.replaceProperty(Platform, 'OS', 'web');
  const timeline = mountTimeline();
  try {
    timeline.load(120);
    for (const [key, position] of [
      ['ArrowRight', 10],
      ['End', 120],
      ['ArrowLeft', 110],
      ['Home', 0],
    ] as const) {
      expect(timeline.key(key)).toBe(true);
      expect(mockPlayer.currentTime).toBe(position);
      expect(timeline.ariaPosition()).toBe(position);
    }
    expect(timeline.key('Tab')).toBe(false);
  } finally {
    timeline.unmount();
    platform.restore();
  }
});

it('applies a Watch timestamp once the media is ready and never rewinds after buffering', () => {
  let renderer!: TestRenderer.ReactTestRenderer;
  const ready = () =>
    act(() => {
      for (const listener of mockListeners.get('statusChange') ?? [])
        listener({ status: 'readyToPlay' });
    });
  mockPlayer.duration = 0;
  mockPlayer.currentTime = 0;
  act(() => {
    renderer = TestRenderer.create(<WatchPlaybackVideo video={{ source: SOURCE, startAt: 42 }} />);
  });
  try {
    ready();
    expect(mockPlayer.currentTime).toBe(0);
    mockPlayer.duration = Infinity;
    ready();
    expect(mockPlayer.currentTime).toBe(0);
    mockPlayer.duration = 120;
    ready();
    expect(mockPlayer.currentTime).toBe(42);
    mockPlayer.currentTime = 63;
    ready();
    expect(mockPlayer.currentTime).toBe(63);
  } finally {
    act(() => renderer.unmount());
    mockPlayer.duration = 0;
    mockPlayer.currentTime = 0;
  }
});
