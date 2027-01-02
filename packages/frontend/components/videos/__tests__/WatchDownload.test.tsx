import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { Linking, Platform } from 'react-native';
import { Button } from '@oxy.so/bloom/button';
import { signInAs, signOutForTests } from '@/test-support/accountScope';
import { WatchDownload } from '../WatchDownload';

const mockQuery = jest.fn();
const mockGet = jest.fn();
const mockToast = jest.fn();
const mockRefetch = jest.fn();
const mockOpen = jest.fn();
jest.mock('@tanstack/react-query', () => ({ useQuery: (options: unknown) => mockQuery(options) }));
jest.mock('@/utils/api', () => ({
  authenticatedClient: { get: (...args: unknown[]) => mockGet(...args) },
}));
jest.mock('@/config', () => ({ API_URL: 'https://api.test/base/' }));
jest.mock('@oxy.so/bloom/button', () => ({ Button: 'Button' }));
jest.mock('@oxy.so/bloom/icons/RiDownload2Line', () => ({ RiDownload2Line: 'Icon' }));
jest.mock('@oxy.so/bloom/toast', () => ({ toast: (...args: unknown[]) => mockToast(...args) }));
jest.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));

const platform = Platform.OS;
const oldWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
const prefix = 'https://api.test/base/watch/downloads/file/';
const url = `${prefix}${'a'.repeat(64)}`;
const path = '/watch/downloads/a%2Fb/3';
let tree: ReactTestRenderer;
function render(viewerId = 'viewer') {
  const node = <WatchDownload key={viewerId} viewerId={viewerId} postId="a/b" mediaIndex={3} />;
  act(() => {
    tree = create(node);
  });
  return tree.root;
}
function press() {
  return tree.root.findByType(Button).props.onPress();
}

beforeEach(() => {
  signInAs('viewer');
  jest.clearAllMocks();
  mockGet.mockReset();
  mockQuery.mockReturnValue({ isSuccess: true, data: true, refetch: mockRefetch });
  jest.spyOn(Linking, 'openURL').mockImplementation(mockOpen);
  Platform.OS = 'android';
});
afterEach(() => {
  act(() => tree.unmount());
  signOutForTests();
  Platform.OS = platform;
  if (oldWindow) Object.defineProperty(globalThis, 'window', oldWindow);
  else Reflect.deleteProperty(globalThis, 'window');
  jest.restoreAllMocks();
});

it('checks eligibility for the active viewer and original attachment but never prefetches a ticket', async () => {
  mockQuery.mockReturnValue({ isSuccess: true, data: false });
  const root = render();
  expect(root.findAllByType(Button)).toHaveLength(0);
  expect(mockGet).not.toHaveBeenCalled();
  const { queryKey, queryFn } = mockQuery.mock.calls[0][0];
  expect(queryKey).toEqual(expect.arrayContaining(['viewer', 'a/b', 3]));
  const signal = new AbortController().signal;
  mockGet.mockResolvedValueOnce({ data: { allowed: true } });
  await expect(queryFn({ signal })).resolves.toBe(true);
  expect(mockGet).toHaveBeenCalledWith(`${path}/eligibility`, {
    signal: expect.anything(),
    retry: false,
  });
  mockGet.mockResolvedValueOnce({ data: { allowed: 'true' } });
  await expect(queryFn({ signal })).resolves.toBe(false);
});

it('cancels eligibility when its query is cancelled, even if the transport resolves', async () => {
  render();
  const { queryFn } = mockQuery.mock.calls[0][0];
  const query = new AbortController();
  mockGet.mockResolvedValueOnce({ data: { allowed: true } });
  const pending = queryFn({ signal: query.signal });
  query.abort();
  await expect(pending).resolves.toBe(false);
  expect(mockGet.mock.calls[0][1].signal.aborted).toBe(true);
});

it('opens one fresh download, even on an immediate second press', async () => {
  const root = render();
  expect(root.findByType(Button).props.children).toBe('videos.download');
  mockGet.mockResolvedValue({ data: { url } });
  await act(async () => {
    await Promise.all([press(), press()]);
  });
  expect(mockGet).toHaveBeenCalledTimes(1);
  expect(mockGet).toHaveBeenCalledWith(path, expect.objectContaining({ retry: false }));
  expect(mockOpen).toHaveBeenCalledWith(url);
  expect(mockToast).not.toHaveBeenCalled();
});

it('uses the current tab on web', async () => {
  const assign = jest.fn();
  Object.defineProperty(globalThis, 'window', {
    value: { location: { assign } },
    configurable: true,
  });
  Platform.OS = 'web';
  render();
  mockGet.mockResolvedValue({ data: { url } });
  await act(press);
  expect(assign).toHaveBeenCalledWith(url);
  expect(mockOpen).not.toHaveBeenCalled();
});

it('drops an in-flight link on an account switch even when the request still resolves', async () => {
  let finish!: (result: unknown) => void;
  mockGet.mockReturnValue(
    new Promise((resolve) => {
      finish = resolve;
    }),
  );
  render();
  let done!: Promise<void>;
  act(() => {
    done = press();
  });
  expect(tree.root.findByType(Button).props.loading).toBe(true);
  act(() => {
    tree.update(<WatchDownload key="other" viewerId="other" postId="a/b" mediaIndex={3} />);
  });
  expect(mockGet.mock.calls[0][1].signal.aborted).toBe(true);
  await act(async () => {
    finish({ data: { url } });
    await done;
  });
  expect(mockOpen).not.toHaveBeenCalled();
  expect(mockToast).not.toHaveBeenCalled();
});

it.each(['android', 'web'] as const)(
  'discards a ticket after a runtime account switch before React commits on %s',
  async (platform) => {
    Platform.OS = platform;
    const assign = jest.fn();
    Object.defineProperty(globalThis, 'window', {
      value: { location: { assign } },
      configurable: true,
    });
    mockGet.mockResolvedValue({ data: { url } });
    render();
    await act(async () => {
      const done = press();
      signInAs('other');
      signInAs('viewer');
      await done;
    });
    expect(mockGet.mock.calls[0][1].signal.aborted).toBe(true);
    expect(mockOpen).not.toHaveBeenCalled();
    expect(assign).not.toHaveBeenCalled();
    expect(mockToast).not.toHaveBeenCalled();
    expect(mockRefetch).not.toHaveBeenCalled();
    expect(tree.root.findByType(Button).props.loading).toBe(false);
  },
);

it('does not request a ticket or eligibility from a stale account action', async () => {
  render();
  signInAs('other');
  await act(press);
  const { queryFn } = mockQuery.mock.calls[0][0];
  await expect(queryFn({ signal: new AbortController().signal })).resolves.toBe(false);
  expect(mockGet).not.toHaveBeenCalled();
  expect(mockToast).not.toHaveBeenCalled();
});

it.each([
  undefined,
  url.replace('api.test', 'api.test.other'),
  url.slice(0, -1),
  `${url}?query`,
  `${url}#x`,
  `${prefix}${'Z'.repeat(64)}`,
])('rejects a malformed or cross-origin ticket and rechecks eligibility (%s)', async (invalid) => {
  mockGet.mockResolvedValue({ data: { url: invalid } });
  render();
  await act(press);
  expect(mockOpen).not.toHaveBeenCalled();
  expect(mockToast).toHaveBeenCalledWith('videos.downloadFailed', { type: 'error' });
  expect(mockRefetch).toHaveBeenCalledTimes(1);
  expect(tree.root.findByType(Button).props.loading).toBe(false);
});
