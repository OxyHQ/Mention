import TestRenderer, { act } from 'react-test-renderer';
import { PlayButton } from '@oxy.so/bloom/media-controls';
import VideoPlayer from '../VideoPlayer';

type Listener = (
  payload:
    | { isPlaying: boolean }
    | { duration: number }
    | { status: string }
    | { currentTime: number; bufferedPosition: number },
) => void;
const mockListeners = new Map<string, Set<Listener>>();
const mockPlaybackReads = jest.fn();
const mockPlaybackDemand = jest.fn();
const mockToggleMuted = jest.fn();
const mockPlayer = {
  playing: false,
  muted: false,
  loop: false,
  currentTime: 0,
  playbackRate: 1,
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
jest.mock('@oxy.so/bloom/media-flight', () => ({ MediaFlightHost: () => null }));
jest.mock('@oxy.so/bloom/video-playback', () => ({
  useVideoPlayback: () => {
    mockPlaybackReads();
    return { shouldPlay: true, claimActive: jest.fn() };
  },
  useVideoPlaybackControl: (...args: unknown[]) => {
    mockPlaybackDemand(...args);
    return true;
  },
}));
jest.mock('@oxy.so/bloom/icons', () => ({
  RiExpandDiagonalSLine: () => null,
  RiReplay10Line: () => null,
  RiForward10Line: () => null,
  RiVolumeMuteLine: () => null,
  RiVolumeUpLine: () => null,
}));
jest.mock('@oxy.so/bloom/button', () => ({ Button: () => null }));
jest.mock('expo-image', () => ({ Image: () => null }));
jest.mock('expo-linear-gradient', () => ({ LinearGradient: () => null }));
jest.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
jest.mock('@/stores/videoMuteStore', () => ({
  useVideoMuteStore: (
    selector: (state: { isMuted: boolean; toggleMuted: typeof mockToggleMuted }) => unknown,
  ) => selector({ isMuted: true, toggleMuted: mockToggleMuted }),
}));
jest.mock('../PlaybackVideoView', () => ({ PlaybackVideoView: () => null }));
jest.mock('@/lib/hlsPlayback', () => ({ needsJsHlsDecoder: () => false }));

const SOURCE = 'https://media.example.test/video.mp4';
const emitPlaying = (isPlaying: boolean) => {
  mockPlayer.playing = isPlaying;
  act(() => {
    for (const listener of mockListeners.get('playingChange') ?? []) listener({ isPlaying });
  });
};

beforeEach(() => {
  jest.useFakeTimers();
  mockListeners.clear();
  mockPlayer.playing = false;
  mockPlayer.play.mockClear();
  mockPlayer.pause.mockClear();
  mockPlaybackReads.mockClear();
  mockPlaybackDemand.mockClear();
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

it('retries only after the Watch fallback fails, using the same player and preferred source', () => {
  const stream = 'https://media.example.test/video.m3u8';
  const playbackObserver = { render: () => null, onSeek: jest.fn() };
  const watchPlayer = (concealed = false) => (
    <VideoPlayer
      src={stream}
      fallbackSrc={SOURCE}
      controlsLayout="watch"
      autoPlay={false}
      concealed={concealed}
      playbackObserver={playbackObserver}
    />
  );
  let renderer!: TestRenderer.ReactTestRenderer;
  act(() => {
    renderer = TestRenderer.create(watchPlayer());
  });
  const decoder = () =>
    renderer.root.findAll((node) => node.props.source && node.props.onSourceError)[0];
  const alert = () => renderer.root.findAllByProps({ testID: 'watch-media-error' })[0];
  try {
    expect(decoder()?.props.source).toBe(stream);
    expect(mockPlaybackDemand).toHaveBeenLastCalledWith(mockPlayer, false, false);
    act(() => decoder()?.props.onSourceError());
    expect(decoder()?.props.source).toBe(SOURCE);
    expect(alert()).toBeUndefined();

    act(() => decoder()?.props.onSourceError());
    expect(decoder()?.props.retryAttempt).toBeUndefined();
    const retry = alert()?.findAll(
      (node) => node.props.children === 'common.retry' && typeof node.props.onPress === 'function',
    )[0];
    expect(retry).toBeDefined();
    act(() => retry?.props.onPress());

    expect(alert()).toBeUndefined();
    expect(decoder()?.props).toMatchObject({
      player: mockPlayer,
      source: stream,
      retryAttempt: 1,
      shouldPlay: false,
    });
    expect(mockPlaybackDemand).toHaveBeenLastCalledWith(mockPlayer, false, true);
    expect(playbackObserver.onSeek).toHaveBeenCalledTimes(1);
    act(() => decoder()?.props.onSourceError());
    expect(decoder()?.props).toMatchObject({ source: SOURCE, retryAttempt: 1, shouldPlay: false });
    expect(mockPlaybackDemand).toHaveBeenLastCalledWith(mockPlayer, false, true);
    expect(alert()).toBeUndefined();

    act(() => renderer.update(watchPlayer(true)));
    expect(mockPlaybackDemand).toHaveBeenLastCalledWith(mockPlayer, false, false);
    act(() => renderer.update(watchPlayer()));
    expect(mockPlaybackDemand).toHaveBeenLastCalledWith(mockPlayer, false, true);
    act(() => {
      for (const listener of mockListeners.get('statusChange') ?? []) {
        listener({ status: 'readyToPlay' });
      }
    });
    expect(mockPlaybackDemand).toHaveBeenLastCalledWith(mockPlayer, false, false);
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

it('seeks within the video and changes actual playback speed with the watch controls', () => {
  let renderer!: TestRenderer.ReactTestRenderer;
  mockPlayer.currentTime = 5;
  mockPlayer.playbackRate = 1;
  const positionsBeforeSeek: number[] = [];
  const observe = jest.fn(() => null);
  act(() => {
    renderer = TestRenderer.create(
      <VideoPlayer
        src={SOURCE}
        controlsLayout="watch"
        playbackObserver={{
          render: observe,
          onSeek: () => positionsBeforeSeek.push(mockPlayer.currentTime),
        }}
      />,
    );
  });
  expect(observe).toHaveBeenCalledWith(mockPlayer);
  const press = (label: string) => {
    const control = renderer.root.findAll(
      (node) => node.props.accessibilityLabel === label && typeof node.props.onPress === 'function',
    )[0];
    expect(control?.props.accessibilityLabel).toBe(label);
    act(() => control?.props.onPress());
  };
  try {
    act(() => {
      for (const listener of mockListeners.get('sourceLoad') ?? []) listener({ duration: 120 });
    });
    press('videos.backTenSeconds');
    expect(mockPlayer.currentTime).toBe(0);
    press('videos.forwardTenSeconds');
    expect(mockPlayer.currentTime).toBe(10);
    expect(positionsBeforeSeek).toEqual([5, 0]);
    press('videos.playbackSpeed');
    expect(mockPlayer.playbackRate).toBe(1.25);
  } finally {
    act(() => renderer.unmount());
  }
});

it('scrubs in both directions and ignores invalid positions and durations', () => {
  let renderer!: TestRenderer.ReactTestRenderer;
  mockPlayer.currentTime = 5;
  act(() => {
    renderer = TestRenderer.create(<VideoPlayer src={SOURCE} controlsLayout="watch" />);
  });
  const setDuration = (duration: number) =>
    act(() => {
      for (const listener of mockListeners.get('sourceLoad') ?? []) listener({ duration });
    });
  try {
    const [timeline] = renderer.root.findAll(
      (node) => node.props.accessibilityRole === 'adjustable' && node.props.onResponderMove,
    );
    if (!timeline) throw new Error('Playback timeline was not rendered');
    const scrub = (handler: string, locationX?: number) =>
      act(() => timeline.props[handler]({ nativeEvent: { locationX } }));
    act(() => timeline.props.onLayout({ nativeEvent: { layout: { width: 200 } } }));
    setDuration(Infinity);
    scrub('onResponderGrant', 100);
    expect(mockPlayer.currentTime).toBe(5);

    setDuration(120);
    scrub('onResponderGrant', 100);
    expect(mockPlayer.currentTime).toBe(60);
    scrub('onResponderMove', 160);
    expect(mockPlayer.currentTime).toBe(96);
    scrub('onResponderMove', 40);
    expect(mockPlayer.currentTime).toBe(24);
    scrub('onResponderMove');
    expect(mockPlayer.currentTime).toBe(24);
    scrub('onResponderRelease', -10);
    expect(mockPlayer.currentTime).toBe(0);
    scrub('onResponderRelease', 210);
    expect(mockPlayer.currentTime).toBe(120);
  } finally {
    act(() => renderer.unmount());
  }
});

it('shows the buffered portion and clears it when the video changes', () => {
  let renderer!: TestRenderer.ReactTestRenderer;
  act(() => {
    renderer = TestRenderer.create(<VideoPlayer src={SOURCE} controlsLayout="watch" />);
  });
  const bufferWidth = () =>
    renderer.root.findAllByProps({ testID: 'video-buffered-progress' })[0]?.props.style[1].width;
  const emitBufferPosition = (bufferedPosition: number) => {
    act(() => {
      for (const listener of mockListeners.get('timeUpdate') ?? []) {
        listener({ currentTime: 15, bufferedPosition });
      }
    });
  };
  try {
    act(() => {
      for (const listener of mockListeners.get('sourceLoad') ?? []) listener({ duration: 120 });
    });
    emitBufferPosition(60);
    expect(bufferWidth()).toBe('50%');
    emitBufferPosition(150);
    expect(bufferWidth()).toBe('100%');
    emitBufferPosition(-1);
    expect(bufferWidth()).toBe('0%');
    emitBufferPosition(60);

    act(() => {
      renderer.update(<VideoPlayer src={`${SOURCE}?next`} controlsLayout="watch" />);
    });
    act(() => {
      for (const listener of mockListeners.get('sourceLoad') ?? []) listener({ duration: 120 });
    });
    expect(bufferWidth()).toBe('0%');
  } finally {
    act(() => renderer.unmount());
  }
});
