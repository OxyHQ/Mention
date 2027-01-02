/** @jest-environment jsdom */

import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import type { PlaybackControls } from '@/components/common/VideoPlayer';
import { useWatchTracks } from '../useWatchTracks.web';

const mockDecoder = jest.fn();
jest.mock('@/lib/hlsPlayback', () => ({
  hlsForVideo: (video: HTMLVideoElement) => mockDecoder(video),
}));

const mockRead = jest.fn();
const mockSave = jest.fn();
jest.mock('@/utils/storage', () => ({
  Storage: {
    get: (key: string) => mockRead(key) ?? Promise.resolve(null),
    set: (...args: unknown[]) => mockSave(...args),
  },
}));

function controls(container: HTMLDivElement): PlaybackControls {
  return {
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
}

it('reports a manual HLS selection while paused without discarding the buffered frame or attaching another decoder', () => {
  const container = document.createElement('div');
  const element = document.createElement('video');
  container.appendChild(element);
  const decoder = {
    levels: [{ height: 360 }, { height: 720 }, { height: 1080 }, { height: 2160 }],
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
  const control = controls(container);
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
  expect(current.quality?.options[0]).toEqual({ id: '3', height: 2160, label: '2160p' });
  expect(current.videoHeight).toBeUndefined();
  Object.defineProperty(element, 'videoHeight', { value: 720 });
  act(() => {
    element.dispatchEvent(new Event('resize'));
  });
  expect(current.videoHeight).toBe(720);
  expect(current.quality?.selected).toBeNull();
  act(() => current.quality?.onChange('2'));
  expect(current.videoHeight).toBe(720);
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

type AudioRow = { label: string; language?: string; enabled: boolean; kind?: string };

function audioList(rows: AudioRow[]) {
  return Object.assign(rows, {
    addEventListener: jest.fn(),
    removeEventListener: jest.fn(),
  });
}

async function withTracks(
  list: ReturnType<typeof audioList>,
  run: (menu: () => ReturnType<typeof useWatchTracks>['audio'], video: HTMLVideoElement) => void,
  film?: Parameters<typeof useWatchTracks>[1],
) {
  const container = document.createElement('div');
  const video = document.createElement('video');
  container.appendChild(video);
  Object.defineProperty(video, 'audioTracks', { value: list });
  const control = controls(container);
  let current!: ReturnType<typeof useWatchTracks>;
  function Probe() {
    current = useWatchTracks(control, film);
    return null;
  }
  let tree!: ReactTestRenderer;
  await act(async () => {
    tree = create(<Probe />);
  });
  try {
    run(() => current.audio, video);
  } finally {
    act(() => tree.unmount());
  }
}

beforeEach(() => {
  mockDecoder.mockReset();
  mockRead.mockReset();
  mockSave.mockReset();
});

it('restores a language on a browser with native HLS, follows track changes and removes listeners', async () => {
  mockRead.mockResolvedValue({ lang: 'ES_mx' });
  const tracks = audioList([
    { label: 'English', language: 'en', enabled: true },
    { label: 'Spanish', language: 'es', enabled: false },
    { label: 'México', language: 'es-MX', enabled: false },
  ]);
  await withTracks(tracks, (audio) => {
    expect(mockRead).toHaveBeenCalledWith('bloom.video.audio');
    expect(tracks.map((track) => track.enabled)).toEqual([false, false, true]);
    expect(audio()?.selected).toBe(audio()?.options[2]?.id);
    expect(mockSave).not.toHaveBeenCalled();
    const selected = audio()?.options[0]?.id ?? null;
    act(() => audio()?.onChange(selected));
    expect(tracks.map((track) => track.enabled)).toEqual([true, false, false]);
    expect(mockSave).toHaveBeenCalledWith('bloom.video.audio', { lang: 'en' });
    const fire = (name: string) =>
      act(() => tracks.addEventListener.mock.calls.find(([type]) => type === name)?.[1]());
    tracks.forEach((track, index) => {
      track.enabled = index === 1;
    });
    fire('change');
    expect(audio()?.selected).toBe(audio()?.options[1]?.id);
    tracks.splice(1, 2);
    fire('removetrack');
    expect(audio()).toBeUndefined();
    tracks.push({ label: 'Français', language: 'fr', enabled: true });
    fire('addtrack');
    expect(audio()?.options).toHaveLength(2);
    expect(mockSave).toHaveBeenCalledTimes(1);
  });
  expect(tracks.removeEventListener.mock.calls).toEqual(tracks.addEventListener.mock.calls);
});

it('prefers the existing hls.js instance and remembers its track language across reordering', async () => {
  const list = audioList([
    { label: 'Native', enabled: true },
    { label: 'Other', enabled: false },
  ]);
  const decoder = {
    levels: [],
    subtitleTracks: [],
    audioTracks: [
      { name: 'Español', lang: 'es' },
      { name: 'English', lang: 'en' },
    ],
    audioTrack: 1,
  };
  mockDecoder.mockReturnValue(decoder);
  await withTracks(list, (audio) => {
    act(() => audio()?.onChange('0'));
    expect(decoder.audioTrack).toBe(0);
    expect(mockSave).toHaveBeenCalledWith('bloom.video.audio', { lang: 'es' });
  });
  mockRead.mockResolvedValue(mockSave.mock.calls[0]?.[1]);
  decoder.audioTracks.reverse();
  decoder.audioTrack = 0;
  await withTracks(list, (audio) => {
    expect(decoder.audioTrack).toBe(1);
    expect(audio()?.selected).toBe('1');
    act(() => audio()?.onChange('4'));
    expect(decoder.audioTrack).toBe(1);
    expect(list[0]?.enabled).toBe(true);
    expect(mockSave).toHaveBeenCalledTimes(1);
  });
});

it.each(['html', 'hls'])('keeps described audio an explicit choice on %s', async (kind) => {
  mockRead.mockResolvedValue({ lang: 'es' });
  const tracks = audioList([
    { label: 'English', language: 'en', enabled: true },
    { label: 'Descripción', language: 'es', kind: 'descriptions', enabled: false },
  ]);
  const decoder = {
    levels: [],
    subtitleTracks: [],
    audioTrack: 0,
    audioTracks: [
      { name: 'English', lang: 'en' },
      { name: 'Descripción', lang: 'es', characteristics: 'public.accessibility.describes-video' },
    ],
  };
  if (kind === 'hls') mockDecoder.mockReturnValue(decoder);
  await withTracks(tracks, (audio) => {
    expect(audio()?.selected).toBe('0');
    expect(mockSave).not.toHaveBeenCalled();
    act(() => audio()?.onChange('1'));
    expect(audio()?.selected).toBe('1');
  });
});

it('chooses the first matching regular dub in browser HLS without saving an implicit choice', async () => {
  const tracks = audioList([
    { label: 'English', language: 'en', enabled: true },
    { label: 'Español', language: 'es-419', enabled: false },
    { label: 'Català', language: 'ca', enabled: false },
  ]);
  mockRead.mockResolvedValue(null);
  mockDecoder.mockReturnValue(undefined);
  await withTracks(
    tracks,
    () => {
      expect(tracks.map((track) => track.enabled)).toEqual([false, false, true]);
      expect(mockSave).not.toHaveBeenCalled();
    },
    {
      languages: ['ca-ES', 'es'],
      tracks: [
        { label: 'English', language: 'en', kind: 'original' },
        { label: 'Español', language: 'es-419', kind: 'dub' },
        { label: 'Català', language: 'ca', kind: 'dub' },
      ],
    },
  );
});
