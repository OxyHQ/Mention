import 'react-native-gesture-handler/jestSetup';
import type { AudioStatus } from 'expo-audio';
import { useLayoutEffect } from 'react';
import TestRenderer, { act } from 'react-test-renderer';
import { playbackSession } from '@/lib/playbackSession';
import { useRadioPlayback, type RadioPlaybackController } from '../useRadioPlayback';

const playlist = 'https://station.invalid/live.m3u8';
const stream = 'https://station.invalid/radio.aac';

function player() {
  let notify: (status: Partial<AudioStatus>) => void;
  const detach = jest.fn();
  return {
    play: jest.fn(),
    pause: jest.fn(),
    remove: jest.fn(),
    playing: false,
    detach,
    addListener: jest.fn((_event: string, report: typeof notify) => {
      notify = report;
      return { remove: detach };
    }),
    // Keep the callback available to simulate a late, already queued native event.
    emit: (status: Partial<AudioStatus>) => act(() => notify(status)),
  };
}

const mockCreate = jest.fn((_source: string) => player());
const mockMode = jest.fn(async (_options: unknown) => {});
jest.mock('react-native-worklets', () => jest.requireActual('react-native-worklets/src/mock'));
jest.mock('react-native-reanimated', () => {
  const { Animated, Easing } = jest.requireActual<typeof import('react-native')>('react-native');
  return { __esModule: true, default: Animated, Easing, ReduceMotion: { System: 'system' } };
});
jest.mock('expo-audio', () => ({
  createAudioPlayer: (source: string) => mockCreate(source),
  setAudioModeAsync: (options: unknown) => mockMode(options),
}));
jest.mock('@oxy.so/core/logger', () => ({ createLogger: () => ({ warn: jest.fn() }) }));

let control: RadioPlaybackController;
let view: TestRenderer.ReactTestRenderer | undefined;

function Probe({ source }: { source?: string }) {
  const playback = useRadioPlayback(source);
  useLayoutEffect(() => {
    control = playback;
  }, [playback]);
  return null;
}

function tune(source?: string) {
  act(() => {
    if (view) view.update(<Probe source={source} />);
    else view = TestRenderer.create(<Probe source={source} />);
  });
}

function play(source: string) {
  const audio = player();
  mockCreate.mockReturnValueOnce(audio);
  act(() => control.toggle());
  expect(mockCreate).toHaveBeenLastCalledWith(source);
  expect(audio.play).toHaveBeenCalledTimes(1);
  return audio;
}

function released(audio: ReturnType<typeof player>) {
  expect(audio.detach).toHaveBeenCalledTimes(1);
  expect(audio.pause).toHaveBeenCalledTimes(1);
  expect(audio.remove).toHaveBeenCalledTimes(1);
}

beforeEach(() => {
  mockCreate.mockClear();
  mockMode.mockClear();
});

afterEach(() => {
  act(() => view?.unmount());
  view = undefined;
  expect(playbackSession.hasOther({})).toBe(false);
});

it('waits for a gesture, cancels buffering and reconnects to the live edge on replay', () => {
  tune();
  act(() => control.toggle());
  tune(playlist);
  expect(mockCreate).not.toHaveBeenCalled();
  expect(mockMode).not.toHaveBeenCalled();
  const first = play(playlist);
  expect(first.addListener).toHaveBeenCalledWith('playbackStatusUpdate', expect.any(Function));
  first.emit({ timeControlStatus: 'waiting', playing: true });
  expect(control).toMatchObject({ isPlaying: false, isLoading: true });
  act(() => control.toggle());
  released(first);
  expect(playbackSession.hasOther({})).toBe(false);

  const next = play(playlist);
  next.emit({ playing: true });
  first.emit({ error: 'cancelled' });
  expect(control).toMatchObject({ isPlaying: true, isLoading: false, failed: false });
  act(() => control.stop());
  act(() => control.stop());
  released(next);
});

it('drops the old station on a source change and releases the new one on unmount', () => {
  tune(stream);
  const first = play(stream);
  first.emit({ playing: true });
  tune(playlist);
  released(first);
  expect(control).toMatchObject({ isPlaying: false, isLoading: false });
  expect(mockCreate).toHaveBeenCalledTimes(1);
  const next = play(playlist);
  first.emit({ didJustFinish: true });
  expect(next.remove).not.toHaveBeenCalled();
  act(() => view?.unmount());
  view = undefined;
  released(next);
});

it('takes playback from video and yields to the next foreground owner', () => {
  const pauseVideo = jest.fn();
  playbackSession.claim({}, pauseVideo);
  tune(stream);
  expect(pauseVideo).not.toHaveBeenCalled();
  const audio = play(stream);
  expect(pauseVideo).toHaveBeenCalledTimes(1);
  audio.emit({ playing: true });
  let release: (() => void) | undefined;
  const video = {};
  act(() => {
    release = playbackSession.claim(video, jest.fn());
  });
  try {
    released(audio);
    expect(playbackSession.hasOther({})).toBe(true);
    expect(playbackSession.hasOther(video)).toBe(false);
    expect(control).toMatchObject({ isPlaying: false, isLoading: false, failed: false });
  } finally {
    release?.();
  }
});

it('reports failure, clears it on retry and treats a normal end as a clean stop', () => {
  tune(stream);
  const first = play(stream);
  first.emit({ playbackState: 'failed' });
  released(first);
  expect(control).toMatchObject({ failed: true, isPlaying: false, isLoading: false });
  const next = play(stream);
  expect(control).toMatchObject({ failed: false, isLoading: true });
  next.emit({ playbackState: 'ended' });
  released(next);
  expect(control).toMatchObject({ failed: false, isLoading: false });
});

it('ignores stale loaded-data snapshots but releases on a real pause', () => {
  tune(stream);
  const audio = play(stream);
  audio.emit({ playing: false });
  expect(control.isLoading).toBe(true);
  audio.playing = true;
  audio.emit({ playing: true });
  audio.emit({ playing: false });
  expect(control.isPlaying).toBe(true);
  audio.emit({ isBuffering: true, playing: true });
  expect(control).toMatchObject({ isLoading: true, isPlaying: false });
  audio.playing = false;
  audio.emit({ playing: false });
  released(audio);
  expect(control).toMatchObject({ isPlaying: false, isLoading: false, failed: false });
});

it.each([false, true])(
  'releases after a synchronous play failure (pause throws: %s)',
  (pauseThrows) => {
    tune(stream);
    const audio = player();
    audio.play.mockImplementation(() => {
      throw new Error('unavailable');
    });
    if (pauseThrows)
      audio.pause.mockImplementation(() => {
        throw new Error('already stopped');
      });
    mockCreate.mockReturnValueOnce(audio);
    act(() => control.toggle());
    released(audio);
    expect(control).toMatchObject({ isPlaying: false, isLoading: false, failed: true });
    expect(playbackSession.hasOther({})).toBe(false);
  },
);

it('retries interrupted audio setup on the next gesture, then reuses the configured mode', async () => {
  // Scope the module's once-per-session configuration to these three gestures.
  await jest.isolateModulesAsync(async () => {
    const { startRadioStream } = jest.requireActual<typeof import('@/lib/radioStream.native')>(
      '@/lib/radioStream.native',
    );
    mockMode.mockRejectedValueOnce(new Error('interrupted'));
    const stop = startRadioStream(playlist, jest.fn());
    expect(mockMode).toHaveBeenCalledWith({
      playsInSilentMode: true,
      interruptionMode: 'mixWithOthers',
    });
    await Promise.resolve();
    stop();
    startRadioStream(stream, jest.fn())();
    startRadioStream(playlist, jest.fn())();
    expect(mockMode).toHaveBeenCalledTimes(2);
  });
});
