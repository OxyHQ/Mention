import 'react-native-gesture-handler/jestSetup';
import type { ReactElement } from 'react';
import TestRenderer, { act } from 'react-test-renderer';
import { BloomThemeProvider } from '@oxy.so/bloom/theme';
import { playbackSession } from '@/lib/playbackSession';
import { MediaPickerSheet } from '../MediaPickerSheet';
import { ProfileSong } from '../ProfileSong';

type Status = {
  playing?: boolean;
  isBuffering?: boolean;
  didJustFinish?: boolean;
  error?: string;
};

function mockPlayer() {
  let report: (status: Status) => void = () => {};
  const detach = jest.fn();
  return {
    playing: false,
    play: jest.fn(),
    pause: jest.fn(),
    remove: jest.fn(),
    addListener: jest.fn((_event: string, listener: (status: Status) => void) => {
      report = listener;
      return { remove: detach };
    }),
    detach,
    send: (status: Status) => act(() => report(status)),
  };
}

const mockCreate = jest.fn((_url: string) => mockPlayer());
const mockSave = jest.fn(async () => ({}));
const mockTrack = {
  type: 'song' as const,
  syraTrackId: 'local',
  title: 'Track',
  artist: 'Artist',
  previewUrl: 'https://example.test/preview',
  startSec: 10,
  durationSec: 75,
};

// The native animation host is absent in Jest. Keep Bloom's controls,
// ownership and cleanup real while evaluating their styles synchronously.
jest.mock('react-native-reanimated', () => {
  const { Animated, Easing } = jest.requireActual<typeof import('react-native')>('react-native');
  return {
    __esModule: true,
    default: Animated,
    Easing,
    useSharedValue: (value: unknown) => ({ value }),
    useAnimatedStyle: (read: () => unknown) => read(),
    useReducedMotion: () => true,
    cancelAnimation: jest.fn(),
    withTiming: (value: number) => value,
    withRepeat: (value: number) => value,
    withSpring: (value: number) => value,
    ReduceMotion: { System: 'system' },
  };
});
jest.mock('react-native-worklets', () => jest.requireActual('react-native-worklets/src/mock'));
jest.mock('expo-font', () => ({ useFonts: () => [true, null], isLoaded: () => true }));
jest.mock('expo-audio', () => ({
  createAudioPlayer: (url: string) => mockCreate(url),
  setAudioModeAsync: jest.fn(async () => {}),
}));
jest.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));
jest.mock('@oxy.so/core/logger', () => ({ createLogger: () => ({ warn: jest.fn() }) }));
jest.mock('@/stores/appearanceStore', () => ({
  useAppearanceStore: (select: (state: unknown) => unknown) =>
    select({ updateMySettings: mockSave }),
}));
jest.mock('@/hooks/useInfiniteCatalogSearch', () => ({
  ResultsFooter: () => null,
  useInfiniteCatalogSearch: (kind: string) => ({
    hasQuery: true,
    results:
      kind === 'song'
        ? [
            mockTrack,
            { ...mockTrack, syraTrackId: 'silent', title: 'Silent', previewUrl: undefined },
          ]
        : [],
  }),
}));
jest.mock('@/components/loading/ContentSkeleton', () => ({ MediaGridSkeleton: () => null }));
jest.mock('@oxy.so/bloom/toast', () => ({ toast: jest.fn() }));

let view: TestRenderer.ReactTestRenderer;
function mount(content: ReactElement) {
  act(() => {
    view = TestRenderer.create(<BloomThemeProvider mode="light">{content}</BloomThemeProvider>);
  });
}

function press(name: string) {
  const target = view.root.findByProps({ accessibilityLabel: name });
  act(() => target.props.onPress());
}

function player(index = 0): ReturnType<typeof mockPlayer> {
  const value = mockCreate.mock.results[index]?.value;
  if (!value) throw new Error('Expected a preview player');
  return value;
}

function released(index = 0) {
  const current = player(index);
  expect(current.detach).toHaveBeenCalledTimes(1);
  expect(current.pause).toHaveBeenCalledTimes(1);
  expect(current.remove).toHaveBeenCalledTimes(1);
}

beforeEach(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  mockCreate.mockClear();
  mockSave.mockClear();
});

afterEach(() => {
  if (view) act(() => view.unmount());
  expect(playbackSession.hasOther({})).toBe(false);
});

const play = 'profile.media.song.play Track, Artist';
const pause = 'profile.media.song.pause Track, Artist';

it('starts only by gesture and cancels even when Android reports intended playback while buffering', () => {
  mount(<ProfileSong song={mockTrack} isOwnProfile={false} onEdit={jest.fn()} />);
  expect(mockCreate).not.toHaveBeenCalled();
  expect(view.root.findAllByProps({ accessibilityLabel: 'profile.media.edit' })).toHaveLength(0);
  press(play);
  expect(mockCreate).toHaveBeenCalledWith(mockTrack.previewUrl);
  player().send({ isBuffering: true, playing: true });
  expect(view.root.findByProps({ accessibilityLabel: pause }).props['aria-busy']).toBe(true);
  press(pause);
  released();
  player().send({ playing: true });
  press(play);
  expect(player(1).play).toHaveBeenCalledTimes(1);
  player(1).send({ didJustFinish: true });
  released(1);
});

it('yields to Watch and stops on edit without touching another owner', () => {
  const edit = jest.fn();
  mount(<ProfileSong song={mockTrack} isOwnProfile onEdit={edit} />);
  press(play);
  player().send({ playing: true });
  const pauseVideo = jest.fn();
  act(() => {
    playbackSession.claim({}, pauseVideo);
  });
  released();
  press('profile.media.edit');
  expect(pauseVideo).not.toHaveBeenCalled();
  press(play);
  expect(pauseVideo).toHaveBeenCalledTimes(1);
  press('profile.media.edit');
  expect(edit).toHaveBeenCalledTimes(2);
  released(1);
});

it('releases on playback failure, source change and unmount', () => {
  mount(<ProfileSong song={mockTrack} isOwnProfile={false} onEdit={jest.fn()} />);
  press(play);
  player().send({ error: 'unavailable' });
  released();
  press(play);
  act(() =>
    view.update(
      <BloomThemeProvider mode="light">
        <ProfileSong
          song={{ ...mockTrack, previewUrl: 'https://example.test/other' }}
          isOwnProfile={false}
          onEdit={jest.fn()}
        />
      </BloomThemeProvider>,
    ),
  );
  released(1);
  press(play);
  act(() => view.unmount());
  released(2);
});

it('stops the previous result when selecting a silent track or switching tabs', () => {
  mount(<MediaPickerSheet currentMedia={mockTrack} onClose={jest.fn()} />);
  press(play);
  press('Silent, Artist');
  released();
  expect(mockCreate).toHaveBeenCalledTimes(1);
  press(play);
  press('profile.media.tabPodcast');
  released(1);
  expect(mockSave).not.toHaveBeenCalled();
});

it('keeps the chosen offset through replay and releases before the sheet closes', async () => {
  const close = jest.fn(() => released(1));
  mount(<MediaPickerSheet currentMedia={mockTrack} onClose={close} />);
  press('profile.media.song.startLater');
  press(play);
  press(pause);
  press(play);
  await act(async () => {
    await view.root.findByProps({ accessibilityLabel: 'profile.media.save' }).props.onPress();
  });
  expect(mockSave).toHaveBeenCalledWith({
    profileMedia: { type: 'song', syraTrackId: 'local', startSec: 15 },
  });
  expect(close).toHaveBeenCalledTimes(1);
});

it('keeps playing through a loaded-data snapshot at time zero and stops on a real pause', () => {
  mount(<ProfileSong song={mockTrack} isOwnProfile={false} onEdit={jest.fn()} />);
  press(play);
  player().playing = true;
  player().send({ playing: true });
  player().send({ playing: false });
  expect(player().remove).not.toHaveBeenCalled();
  player().playing = false;
  player().send({ playing: false });
  released();
});
