import { Platform, StyleSheet } from 'react-native';
import TestRenderer, { act } from 'react-test-renderer';
import { SensitiveMediaCover } from '../SensitiveMediaCover';

/**
 * The cover hides what is behind it. expo-blur cannot blur on Android without a
 * blur target, so the translucent tint alone would leave the media readable.
 */
jest.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, options?: { defaultValue?: string }) => options?.defaultValue ?? key,
  }),
}));
jest.mock('expo-blur', () => ({
  ...jest.requireActual('expo-blur'), BlurView: () => null }));
jest.mock('@oxy.so/bloom/styles', () => ({
  ...jest.requireActual('@oxy.so/bloom/styles'), tokens: { ...jest.requireActual('@oxy.so/bloom/styles').tokens, hitSlop: { md: 8 } } }));
jest.mock('@oxy.so/bloom/icons', () => ({
  ...jest.requireActual('@oxy.so/bloom/icons'), RiEyeOffLine: () => null }));

const original = Platform.OS;
afterEach(() => {
  Platform.OS = original;
});

function background(os: typeof Platform.OS) {
  Platform.OS = os;
  let tree!: TestRenderer.ReactTestRenderer;
  act(() => {
    tree = TestRenderer.create(<SensitiveMediaCover onReveal={jest.fn()} />);
  });
  const style = tree.root.findByProps({ accessibilityRole: 'button' }).props.style;
  return StyleSheet.flatten(style).backgroundColor;
}

it('is opaque on Android', () => {
  expect(background('android')).toBe('#191919');
});

it('lets the blur show through where there is one', () => {
  expect(background('ios')).toBeUndefined();
});
