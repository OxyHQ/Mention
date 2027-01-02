import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { VideoControls } from '@oxy.so/bloom/video-controls';
import type { PlaybackControls } from '@/components/common/VideoPlayer';
import { WatchControls } from '../WatchControls';
import { createWatchClock, type WatchClock } from '../watchMedia';

let mockEnded: () => void;
jest.mock('expo', () => ({
  useEventListener: (_player: unknown, name: string, callback: () => void) => {
    if (name === 'playToEnd') mockEnded = callback;
  },
}));
jest.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
jest.mock('@oxy.so/bloom/video-controls', () => ({ VideoControls: 'VideoControls' }));
jest.mock('../useWatchTracks', () => ({ useWatchTracks: () => ({}) }));
jest.mock('../WatchCaptions', () => ({ WatchCaptions: () => null }));

function controls(
  clock: WatchClock,
  onSeek: (seconds: number) => void,
  duration: number,
  failed = false,
) {
  const state: PlaybackControls = {
    player: { status: 'readyToPlay', loop: false } as PlaybackControls['player'],
    onSeek,
    failed,
    duration,
    muted: false,
    playing: true,
    currentTime: 2,
    onPlayingChange: jest.fn(),
    onMutedChange: jest.fn(),
    getContainer: () => null,
    onSystemFullscreen: jest.fn(),
  };
  return (
    <WatchControls
      state={state}
      media={{ clock }}
      stage={{ fullscreen: false, change: jest.fn() }}
      renderSurface={(surface) => surface}
      claim={jest.fn()}
      release={jest.fn()}
      retry={jest.fn()}
      captionLanguage={null}
      onCaptionLanguageChange={jest.fn()}
      autoplay={false}
      onAutoplayChange={jest.fn()}
    />
  );
}

it('seeks via the active decoder including after end, and releases on error, change of video and unmount', () => {
  const clock = createWatchClock(0);
  const seek = jest.fn();
  let tree!: ReactTestRenderer;
  act(() => {
    tree = create(controls(clock, seek, 0));
  });
  for (const duration of [-1, Infinity, NaN]) {
    act(() => tree.update(controls(clock, seek, duration)));
    expect(clock.duration()).toBe(0);
    clock.seek(1);
  }
  act(() => tree.update(controls(clock, seek, 10)));
  act(() => mockEnded());
  expect(tree.root.findByType(VideoControls).props.ended).toBe(true);
  for (const invalid of [-1, NaN, Infinity, 10, 12]) clock.seek(invalid);
  expect(seek).not.toHaveBeenCalled();
  act(() => clock.seek(0));
  expect(seek).toHaveBeenCalledWith(0);
  expect(tree.root.findByType(VideoControls).props.ended).toBe(false);
  act(() => tree.update(controls(clock, seek, 10, true)));
  expect(clock.duration()).toBe(0);
  clock.seek(1);
  act(() => tree.update(controls(clock, seek, 10)));
  const next = createWatchClock(1);
  const nextSeek = jest.fn();
  act(() => tree.update(controls(next, nextSeek, 20)));
  clock.seek(2);
  expect(seek).toHaveBeenCalledTimes(1);
  act(() => next.seek(19.95));
  expect(nextSeek).toHaveBeenCalledWith(19.95);
  act(() => tree.unmount());
  next.seek(3);
  expect(nextSeek).toHaveBeenCalledTimes(1);
  expect(next.duration()).toBe(0);
});

it('never notifies transcript readers on decoder ticks or clears a newer binding with a stale cleanup', () => {
  const clock = createWatchClock(1);
  const changed = jest.fn();
  const unsubscribe = clock.subscribe(changed);
  const dispose = clock.bindSeek(100, jest.fn());
  const seek = jest.fn();
  const cleanup = clock.bindSeek(50, seek);
  changed.mockClear();
  clock.update(1);
  clock.update(10.5);
  dispose();
  expect(clock.read()).toBe(10);
  expect(changed).not.toHaveBeenCalled();
  clock.seek(15);
  expect(seek).toHaveBeenCalledWith(15);
  unsubscribe();
  cleanup();
  expect(changed).not.toHaveBeenCalled();
});
