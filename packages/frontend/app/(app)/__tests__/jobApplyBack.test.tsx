import 'expo-router/build/testing-library/mocks';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ExpoRoot, ExperimentalStack, Slot, router } from 'expo-router';
import { getMockContext } from 'expo-router/build/testing-library/mock-config';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { BackHandler, DeviceEventEmitter, Platform } from 'react-native';
import { PageHeader } from '@oxy.so/bloom/page-header';
import { viewerQueryKeys } from '@/lib/viewerQueryKeys';
import JobApplyScreen from '../jobs/[id]/apply';

// Keep Bloom's actual useHardwareBack, Expo's navigation and Android's
// subscription order. Capture ownership just before it crosses the native bridge.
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

jest.mock('@/components/loading/ContentSkeleton', () => ({ FormSkeleton: 'FormSkeleton' }));
jest.mock('@oxy.so/bloom/page-header', () => ({ PageHeader: 'PageHeader' }));
jest.mock('@oxy.so/bloom/button', () => ({ Button: 'Button' }));
jest.mock('@oxy.so/bloom/card', () => ({ Card: 'Card' }));
jest.mock('@oxy.so/bloom/chip', () => ({ Chip: 'Chip' }));
jest.mock('@oxy.so/bloom/field', () => ({ Field: 'Field' }));
jest.mock('@oxy.so/bloom/input-group', () => ({
  InputGroup: 'InputGroup',
  InputGroupAddon: 'Addon',
}));
jest.mock('@oxy.so/bloom/text-field', () => ({ TextField: 'Field', TextFieldInput: 'Input' }));
jest.mock('@oxy.so/bloom/textarea', () => ({ Textarea: 'Textarea' }));
jest.mock('@oxy.so/bloom/toast', () => ({ toast: jest.fn() }));
jest.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));

const listing = {
  job: { id: 'role', applicationMode: 'mention', status: 'published', employerOxyUserId: 'org' },
};
const employer = { username: 'employer' };
const mockGetJob = jest.fn().mockResolvedValue(listing);
const mockGetEmployer = jest.fn().mockResolvedValue(employer);
const mockMetric = jest.fn();
const mockSubmit = jest.fn();
jest.mock('@/services/jobsService', () => ({
  jobsService: { get: (...args: unknown[]) => mockGetJob(...args) },
  recordJobMetric: (...args: unknown[]) => mockMetric(...args),
}));
jest.mock('@/services/jobApplicationsService', () => ({
  jobApplicationsService: { submit: (...args: unknown[]) => mockSubmit(...args) },
}));
jest.mock('@oxy.so/services/ui/client', () => ({
  useAuth: () => ({ user: { id: 'reader' }, oxyServices: { users: { get: mockGetEmployer } } }),
}));

const context = getMockContext({
  _layout: () => <Slot />,
  '(app)/_layout': () => <ExperimentalStack screenOptions={{ headerShown: false }} />,
  '(app)/index': () => null,
  '(app)/jobs/[id]/apply': JobApplyScreen,
  '(app)/cover': () => null,
});

const android = BackHandler as typeof BackHandler & {
  setNativeNavigationEnabled(enabled: boolean): void;
};
const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
let tree: ReactTestRenderer;
afterEach(() => {
  act(() => tree?.unmount());
  client.clear();
  android.setNativeNavigationEnabled(false);
  jest.restoreAllMocks();
});

it('consumes Android Back only while review is in front and keeps the application editable', async () => {
  jest.replaceProperty(Platform, 'OS', 'android');
  android.setNativeNavigationEnabled(true);
  client.setQueryData(viewerQueryKeys.jobDetail('reader', 'role'), listing);
  client.setQueryData(viewerQueryKeys.jobEmployerProfile('reader', 'org'), employer);
  await act(async () => {
    tree = create(
      <QueryClientProvider client={client}>
        <ExpoRoot context={context} location="/" />
      </QueryClientProvider>,
    );
  });
  await act(async () => router.push('/jobs/role/apply'));
  const name = () => tree.root.findByProps({ label: 'jobs.apply.displayName' });
  const note = () => tree.root.findByProps({ accessibilityLabel: 'jobs.apply.coverNote' });
  const review = () =>
    act(async () => tree.root.findByProps({ children: 'jobs.apply.review' }).props.onPress());
  expect(mockSetOwnership).toHaveBeenLastCalledWith(true, false);
  act(() => {
    name().props.onChangeText('Test Reader');
    note().props.onChangeText('Keep this draft');
  });

  await review();
  expect(mockSetOwnership).toHaveBeenLastCalledWith(true, true);
  await act(async () => router.push('/cover'));
  expect(mockSetOwnership).toHaveBeenLastCalledWith(true, false);
  await act(async () => router.back());
  expect(mockSetOwnership).toHaveBeenLastCalledWith(true, true);
  await act(async () => DeviceEventEmitter.emit('hardwareBackPress'));
  expect(name().props.value).toBe('Test Reader');
  expect(note().props.value).toBe('Keep this draft');
  expect(mockSetOwnership).toHaveBeenLastCalledWith(true, false);

  await review();
  act(() => tree.root.findByType(PageHeader).props.onBack());
  expect(note().props.value).toBe('Keep this draft');
  expect(mockSetOwnership).toHaveBeenLastCalledWith(true, false);
  expect(mockGetJob).toHaveBeenCalledTimes(1);
  expect(mockGetEmployer).toHaveBeenCalledTimes(1);
  expect(mockMetric).toHaveBeenCalledTimes(1);
  expect(mockSubmit).not.toHaveBeenCalled();
  await act(async () => DeviceEventEmitter.emit('hardwareBackPress'));
  expect(tree.root.findAllByType(JobApplyScreen)).toHaveLength(0);
});
