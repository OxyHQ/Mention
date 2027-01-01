import { BloomThemeProvider } from '@oxy.so/bloom/theme';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { I18nManager, TextInput } from 'react-native';
import { createWatchClock } from '../watchMedia';
import WatchTranscript from '../WatchTranscript';

jest.mock('expo-font', () => ({ useFonts: () => [true, null], isLoaded: () => true }));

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
jest.mock('@/config', () => ({ API_URL: 'https://mention.test' }));
jest.mock('@/hooks/useOptimizedMediaQuery', () => ({ useIsScreenNotMobile: () => false }));
jest.mock('@oxy.so/bloom/dialog', () => ({ Dialog: 'Dialog' }));
jest.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (k: string) => k, i18n: { language: 'ar' } }),
}));
afterEach(() => {
  jest.restoreAllMocks();
});

it('lets a phone reader find a long Arabic line and press its full Bloom row to seek', async () => {
  jest.replaceProperty(I18nManager, 'isRTL', true);
  const line = 'مرحبا بكم في هذا الفيلم '.repeat(6).trim();
  const fetch = jest
    .spyOn(globalThis, 'fetch')
    .mockResolvedValue(new Response(`WEBVTT\n\n00:01.500 --> 00:12.000\n${line}`));
  const clock = createWatchClock(0);
  const seek = jest.fn();
  const detach = clock.bindSeek(15, seek);
  let tree!: ReactTestRenderer;
  await act(async () => {
    tree = create(
      <BloomThemeProvider mode="light">
        <WatchTranscript
          clock={clock}
          captions={[
            { language: 'en', label: 'English', url: '/en.vtt' },
            { language: 'ar', label: 'العربية', url: '/ar.vtt' },
          ]}
          onClose={jest.fn()}
        />
      </BloomThemeProvider>,
    );
  });
  try {
    expect(fetch.mock.calls[0][0]).toBe('https://mention.test/ar.vtt');
    const search = tree.root.findByType(TextInput);
    act(() => search.props.onChangeText('سينما'));
    expect(tree.root.findAllByProps({ title: line })).toHaveLength(0);
    act(() => search.props.onChangeText('الفيلم'));
    const row = tree.root.findByProps({ title: line });
    expect(row.props.titleNumberOfLines).toBe(0);
    const link = row.findAll(
      (node) =>
        node.props.accessibilityRole === 'button' && typeof node.props.onPress === 'function',
    )[0];
    expect(link.props.accessibilityLabel).toContain(line);
    act(() => link.props.onPress());
    expect(seek).toHaveBeenCalledWith(1.5);
  } finally {
    act(() => tree.unmount());
    detach();
  }
});
