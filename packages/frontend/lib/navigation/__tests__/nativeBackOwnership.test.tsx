import 'expo-router/build/testing-library/mocks';
import { ExpoRoot, ExperimentalStack, Slot, router, usePreventRemove } from 'expo-router';
import { navigationRef } from 'expo-router/build/global-state/navigationRef';
import { getMockContext } from 'expo-router/build/testing-library/mock-config';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { BackHandler, Platform } from 'react-native';
import { SectionSlot } from '../SectionSlot.android';

// Jest normally resolves iOS. Exercise Android's actual BackHandler and Expo's
// native subscription, recording the final call at the platform boundary.
jest.mock('react-native/Libraries/Utilities/BackHandler', () =>
  jest.requireActual('react-native/Libraries/Utilities/BackHandler.android'),
);
jest.mock('expo-router/build/fork/useBackButton', () =>
  jest.requireActual('expo-router/build/fork/useBackButton.native'),
);
const mockSetOwnership = jest.fn();
jest.mock('react-native/Libraries/NativeModules/specs/NativeDeviceEventManager', () => ({
  __esModule: true,
  default: {
    setNativeNavigationEnabled: (enabled: boolean, blocked: boolean) =>
      mockSetOwnership(enabled, blocked),
  },
}));

function Guarded() {
  usePreventRemove(true);
  return null;
}

const android = BackHandler as typeof BackHandler & {
  setNativeNavigationEnabled: (enabled: boolean) => void;
};
let tree: ReactTestRenderer;
afterEach(() => {
  act(() => tree?.unmount());
  android.setNativeNavigationEnabled(false);
  jest.restoreAllMocks();
});

it('updates Android Back ownership after Suspense resolves a cold link', async () => {
  jest.replaceProperty(Platform, 'OS', 'android');
  let resolveLink!: (path: string) => void;
  const initialPath = new Promise<string>((resolve) => {
    resolveLink = resolve;
  });
  const context = getMockContext({
    '+native-intent': { redirectSystemPath: () => initialPath },
    _layout: () => <Slot />,
    '(app)/_layout': () => <ExperimentalStack screenOptions={{ headerShown: false }} />,
    '(app)/index': () => null,
    '(app)/explore/_layout': () => <SectionSlot />,
    '(app)/explore/index': () => null,
    '(app)/explore/trending': () => null,
    '(app)/guarded': Guarded,
  });

  android.setNativeNavigationEnabled(true);
  await act(async () => {
    tree = create(<ExpoRoot context={context} location="/" />);
  });
  // Commit the fallback first, just like a cold start with asynchronous linking.
  expect(navigationRef.current).toBeNull();
  await act(async () => resolveLink('/'));
  await act(async () => router.navigate('/explore'));
  await act(async () => router.push('/explore/trending'));
  expect(navigationRef.current?.isNativeBackNavigationOwned()).toBe(true);
  expect(mockSetOwnership).toHaveBeenLastCalledWith(true, false);

  await act(async () => router.push('/guarded'));
  expect(navigationRef.current?.isNativeBackNavigationOwned()).toBe(false);
  expect(mockSetOwnership).toHaveBeenLastCalledWith(true, true);
});
