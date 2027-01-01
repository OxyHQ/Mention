/** @jest-environment jsdom */

import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import type { PlaybackControls } from '@/components/common/VideoPlayer';
import { useWatchTracks } from '../useWatchTracks.web';

const mockDecoder = jest.fn();
jest.mock('@/lib/hlsPlayback', () => ({
  hlsForVideo: (video: HTMLVideoElement) => mockDecoder(video),
}));

it('reports a manual HLS selection while paused without discarding the buffered frame or attaching another decoder', () => {
  const container = document.createElement('div');
  const element = document.createElement('video');
  container.appendChild(element);
  const decoder = {
    levels: [{ height: 360 }, { height: 720 }, { height: 1080 }],
    manualLevel: -1,
    get autoLevelEnabled() {
      return this.manualLevel === -1;
    },
    get nextLevel() {
      return 1;
    },
    set nextLevel(value: number) {
      this.manualLevel = value;
    },
    audioTracks: [{ name: 'English' }, { name: 'Español' }],
    audioTrack: 0,
    subtitleTracks: [{ name: 'Spanish' }],
    subtitleTrack: -1,
  };
  mockDecoder.mockReturnValue(decoder);
  const control: PlaybackControls = {
    player: {} as PlaybackControls['player'],
    getContainer: () => container,
    playing: false,
    muted: true,
    currentTime: 0,
    duration: 60,
    failed: false,
    onSeek: jest.fn(),
    onMutedChange: jest.fn(),
    onPlayingChange: jest.fn(),
    onSystemFullscreen: jest.fn(),
  };
  let current!: ReturnType<typeof useWatchTracks>;
  function Probe({ tick = 0 }: { tick?: number }) {
    current = useWatchTracks({ ...control, currentTime: tick / 4, getContainer: () => container });
    return null;
  }
  let tree!: ReactTestRenderer;
  act(() => {
    tree = create(<Probe />);
  });
  expect(mockDecoder).toHaveBeenCalledWith(element);
  const reads = mockDecoder.mock.calls.length;
  const initial = current;
  for (let tick = 1; tick <= 40; tick++) {
    act(() => tree.update(<Probe tick={tick} />));
  }
  expect(mockDecoder).toHaveBeenCalledTimes(reads);
  expect(current).toBe(initial);
  expect(current.quality?.selected).toBeNull();
  act(() => current.quality?.onChange('2'));
  expect(current.quality?.selected).toBe('2');
  expect(decoder.manualLevel).toBe(2);
  expect(decoder.nextLevel).toBe(1);
  act(() => current.quality?.onChange('invalid'));
  expect(decoder.manualLevel).toBe(2);
  act(() => current.quality?.onChange(null));
  expect(decoder.manualLevel).toBe(-1);
  expect(current.quality?.selected).toBeNull();
  act(() => current.audio?.onChange('1'));
  expect(decoder.audioTrack).toBe(1);
  act(() => current.captions?.onChange('0'));
  expect(decoder.subtitleTrack).toBe(0);
  act(() => current.captions?.onChange(null));
  expect(decoder.subtitleTrack).toBe(-1);

  mockDecoder.mockReturnValue(undefined);
  act(() => {
    element.dispatchEvent(new Event('emptied'));
  });
  expect(current.quality).toBeUndefined();
  expect(current.audio).toBeUndefined();
  expect(current.captions).toBeUndefined();
  act(() => tree.unmount());
  mockDecoder.mockClear();
  element.dispatchEvent(new Event('loadedmetadata'));
  expect(mockDecoder).not.toHaveBeenCalled();
});
