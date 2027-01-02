import TestRenderer, { act } from 'react-test-renderer';
import { RadioPlayer } from '../RadioPlayer';

const mockToggle = jest.fn();
let mockState = { isPlaying: false, isLoading: false, failed: false };
jest.mock('@/hooks/useRadioPlayback', () => ({
  useRadioPlayback: (url: string | undefined) => ({
    ...mockState,
    toggle: mockToggle,
    stop: jest.fn(),
    url,
  }),
}));
jest.mock('@oxy.so/bloom/audio-player', () => {
  const { Pressable, Text } = jest.requireActual<typeof import('react-native')>('react-native');
  return {
    MiniPlayer: ({
      title,
      subtitle,
      playing,
      loading,
      onPlayPause,
      playLabel,
      pauseLabel,
    }: {
      title: string;
      subtitle?: string;
      playing: boolean;
      loading?: boolean;
      onPlayPause: () => void;
      playLabel?: string;
      pauseLabel?: string;
    }) => (
      <Pressable
        testID="play"
        accessibilityLabel={playing || loading ? pauseLabel : playLabel}
        onPress={onPlayPause}
      >
        <Text>{`${title}|${subtitle}|${playing ? 'playing' : loading ? 'loading' : 'idle'}`}</Text>
      </Pressable>
    ),
  };
});
jest.mock('@oxy.so/bloom/theme', () => ({
  useTheme: () => ({ colors: { primary: '#06f', textSecondary: '#666' } }),
}));
jest.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, options?: { station?: string }) =>
      ({
        'agora.radio.live': 'Live',
        'agora.radio.play': `Play ${options?.station}`,
        'agora.radio.stop': `Stop ${options?.station}`,
        'agora.radio.playError': "Couldn't play",
      })[key] ?? key,
  }),
}));

const radio = {
  id: 's',
  stationName: 'WNYC FM',
  officialSiteUrl: 'https://www.wnyc.org/',
  playback: 'direct' as const,
  streamUrl: 'https://fm939.wnyc.org/wnycfm',
};

let renderer: TestRenderer.ReactTestRenderer;
const show = (value = radio) => {
  act(() => renderer?.unmount());
  act(() => {
    renderer = TestRenderer.create(<RadioPlayer radio={value} />);
  });
};
const text = () => JSON.stringify(renderer.toJSON());
const levelLabel = () =>
  renderer.root.find((n) => n.props.testID === 'radio-level' && typeof n.type === 'string').props
    .accessibilityLabel;

beforeEach(() => {
  mockToggle.mockReset();
  mockState = { isPlaying: false, isLoading: false, failed: false };
});

afterEach(() => {
  // LevelBars owns animation frames even while settling to its idle level.
  act(() => renderer?.unmount());
});

describe('RadioPlayer', () => {
  it("plays the station's own stream with a play control named for the station", () => {
    show();
    const button = renderer.root.findByProps({ testID: 'play' });
    expect(button.props.accessibilityLabel).toBe('Play WNYC FM');
    expect(text()).toContain('WNYC FM|Live|idle');
    act(() => button.props.onPress());
    expect(mockToggle).toHaveBeenCalledTimes(1);
  });

  it('says it is playing, and offers to stop', () => {
    mockState = { isPlaying: true, isLoading: false, failed: false };
    show();
    expect(text()).toContain('playing');
    expect(renderer.root.findByProps({ testID: 'play' }).props.accessibilityLabel).toBe(
      'Stop WNYC FM',
    );
  });

  it('moves its level bars only while the station is actually playing', () => {
    show();
    expect(levelLabel()).toBe('No audio');
    mockState = { isPlaying: false, isLoading: true, failed: false };
    show();
    expect(levelLabel()).toBe('No audio');
    mockState = { isPlaying: true, isLoading: false, failed: false };
    show();
    expect(levelLabel()).toBe('Audio playing');
  });

  it('tells the listener when the station could not be played', () => {
    mockState = { isPlaying: false, isLoading: false, failed: true };
    show();
    expect(text()).toContain("Couldn't play");
  });

  it('renders nothing for a station with no stream of its own', () => {
    show({ ...radio, streamUrl: undefined as unknown as string });
    expect(renderer.toJSON()).toBeNull();
  });
});
