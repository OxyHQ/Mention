import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { viewerQueryKeys } from '@/lib/viewerQueryKeys';
import UploadQualityPage from '../upload-quality';

let mockViewer: string | undefined;
let mockSession: string;
let mockEpoch: number;
let mockResolving: boolean;
const mockGet = jest.fn();
const mockSet = jest.fn();
const mockAccess = jest.fn();
const mockToast = jest.fn();
const mockServices = {
  http: { getSessionEpoch: () => mockEpoch },
  appData: { get: mockGet, set: mockSet },
};
jest.mock('@/lib/oxyServices', () => ({
  get oxyServices() {
    return mockServices;
  },
}));
jest.mock('@/lib/mentionPlusAccess', () => ({
  readMentionPlusAccess: (...args: unknown[]) => mockAccess(...args),
}));
jest.mock('@/lib/accountScope', () => ({ currentAccountId: () => mockViewer }));
jest.mock('@oxy.so/services/ui/client', () => ({
  useAuth: () => ({
    user: mockViewer ? { id: mockViewer } : undefined,
    canUsePrivateApi: Boolean(mockViewer) && !mockResolving,
    isPrivateApiPending: mockResolving,
    oxyServices: mockServices,
  }),
  useOxy: () => ({ activeSessionId: mockSession }),
  OxyAuthPrompt: 'SignIn',
}));
jest.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
jest.mock('@/components/loading/ContentSkeleton', () => ({ SettingsSkeleton: 'Skeleton' }));
jest.mock('@oxy.so/bloom/button', () => ({ Button: 'Button' }));
jest.mock('@oxy.so/bloom/settings-modal', () => ({ SettingsGeneralPage: 'Page' }));
jest.mock('@oxy.so/bloom/settings-modal/select', () => ({ SettingsSelect: 'Select' }));
jest.mock('@oxy.so/bloom/toast', () => ({
  toast: { error: (message: string) => mockToast(message) },
}));

let renderer: ReactTestRenderer;
let client: QueryClient;
const find = (type: string) => renderer.root.findAll((node) => String(node.type) === type);
const row = () => find('Page')[0].props.sections[0].rows[0];
const picker = () => row().control.props;
const choices = () => picker().items.map(({ value }: { value: string }) => value);

async function settle() {
  await act(async () => {
    await jest.advanceTimersByTimeAsync(10);
  });
}
async function render(refresh = false) {
  const tree = (
    <QueryClientProvider client={client}>
      <UploadQualityPage />
    </QueryClientProvider>
  );
  await act(async () => {
    if (refresh) renderer.update(tree);
    else renderer = create(tree);
  });
  await settle();
}

beforeEach(() => {
  jest.useFakeTimers();
  jest.clearAllMocks();
  client = new QueryClient();
  mockViewer = 'one';
  mockSession = 's1';
  mockEpoch = 1;
  mockResolving = false;
  mockGet.mockResolvedValue(null);
  mockAccess.mockResolvedValue(false);
  mockSet.mockImplementation(async (_app, _key, value) => value);
});
afterEach(() => {
  act(() => renderer?.unmount());
  client.clear();
  jest.useRealTimers();
});

it('never reads private settings or capabilities for guests or resolving sessions', async () => {
  mockResolving = true;
  await render();
  expect(find('Skeleton')).toHaveLength(1);
  mockViewer = undefined;
  mockResolving = false;
  await render(true);
  expect(find('SignIn')[0].props.label).toBe('settings.uploadQuality.signInRequired');
  expect(mockAccess).not.toHaveBeenCalled();
  expect(mockGet).not.toHaveBeenCalled();
  expect(mockSet).not.toHaveBeenCalled();
});

it('requires an explicit choice and saves the exact account string once, even on rapid taps', async () => {
  await render();
  expect(mockGet).toHaveBeenCalledWith('mention', 'upload-quality');
  expect(mockAccess).toHaveBeenCalledWith(mockServices, 'one');
  expect(choices()).toEqual(['unchosen', 'standard', 'hd']);
  expect(picker().value).toBe('unchosen');
  await act(async () => {
    await picker().onChange('original');
    await picker().onChange('unchosen');
  });
  expect(mockSet).not.toHaveBeenCalled();
  await act(async () => {
    await Promise.all([picker().onChange('standard'), picker().onChange('hd')]);
  });
  await settle();
  expect(mockSet).toHaveBeenCalledTimes(1);
  expect(mockSet).toHaveBeenCalledWith('mention', 'upload-quality', 'standard');
  expect(picker().value).toBe('standard');
  expect(choices()).toEqual(['standard', 'hd']);
});

it.each([true, false])(
  'shows the effective quality without overwriting the Original choice, with access %s',
  async (access) => {
    mockGet.mockResolvedValue('original');
    mockAccess.mockResolvedValue(access);
    await render();
    expect(choices().includes('original')).toBe(access);
    expect(picker().value).toBe(access ? 'original' : 'hd');
    await act(async () => {
      await picker().onChange(picker().value);
    });
    expect(mockSet).not.toHaveBeenCalled();
  },
);

it('retries a read, keeps the last acknowledged choice on failed saves and allows Original only with access', async () => {
  mockGet.mockRejectedValueOnce(new Error('offline')).mockResolvedValue('standard');
  mockAccess.mockResolvedValue(true);
  await render();
  expect(row().key).toBe('retry');
  await act(async () => {
    picker().onPress();
  });
  await settle();
  mockSet.mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce('hd');
  for (let i = 0; i < 2; i++) {
    await act(async () => {
      await picker().onChange('original');
    });
    await settle();
    expect(picker().value).toBe('standard');
    expect(mockToast).toHaveBeenCalledWith('settings.saveFailed');
  }
  await act(async () => {
    await picker().onChange('original');
  });
  await settle();
  expect(picker().value).toBe('original');
});

it('does not revive another session or expose a previous account’s choice after a late save', async () => {
  mockGet.mockResolvedValueOnce('hd').mockResolvedValueOnce(null);
  mockAccess.mockResolvedValueOnce(true);
  await render();
  let finish!: (value: string) => void;
  mockSet.mockReturnValueOnce(
    new Promise((resolve) => {
      finish = resolve;
    }),
  );
  const previous = picker();
  act(() => {
    void previous.onChange('original');
  });
  expect(picker().disabled).toBe(true);
  mockViewer = 'two';
  mockSession = 's2';
  mockEpoch++;
  await render(true);
  await act(async () => {
    finish('original');
    await previous.onChange('standard');
  });
  await settle();
  expect(mockSet).toHaveBeenCalledTimes(1);
  expect(mockToast).not.toHaveBeenCalled();
  expect(client.getQueryData(viewerQueryKeys.uploadQuality('one', 's1'))).toBeUndefined();
  expect(picker().value).toBe('unchosen');
  expect(choices()).not.toContain('original');
});
