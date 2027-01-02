/** Run real Bloom controls synchronously in native renderer tests without an animation runtime. */
import 'react-native-gesture-handler/jestSetup';
jest.mock('react-native-worklets', () => jest.requireActual('react-native-worklets/src/mock'));
jest.mock('react-native-reanimated', () => {
  const { Animated, Easing } = jest.requireActual<typeof import('react-native')>('react-native');
  return {
    __esModule: true,
    ...jest.requireActual('react-native-reanimated/src/interpolation'),
    ...jest.requireActual('react-native-reanimated/src/isSharedValue'),
    default: Animated,
    Easing,
    useSharedValue: (value: unknown) => ({ value }),
    useDerivedValue: (read: () => unknown) => ({ value: read() }),
    useAnimatedReaction: jest.fn(),
    // Gesture Handler composes the simultaneous pan, pinch and rotation
    // listeners. There is no native event stream in this renderer.
    useComposedEventHandler: jest.fn(),
    useAnimatedScrollHandler: jest.fn(),
    useAnimatedProps: (read: () => unknown) => read(),
    useAnimatedStyle: (read: () => unknown) => read(),
    useFrameCallback: () => ({ setActive: jest.fn() }),
    useReducedMotion: () => true,
    cancelAnimation: jest.fn(),
    withTiming: (value: number) => value,
    withRepeat: (value: number) => value,
    withSpring: (value: number) => value,
    ReduceMotion: { System: 'system' },
  };
});
