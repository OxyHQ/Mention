import {
  FREE_POST_EDIT_MINUTES,
  PLUS_POST_EDIT_MINUTES,
  type MentionPlusFeatures,
} from '@mention/shared-types/post';
import TestRenderer, { act } from 'react-test-renderer';
import { useMentionPlusFeatures } from '../useMentionPlusFeatures';

const mockPrivateGet = jest.fn();
const mockPublicGet = jest.fn();
let mockAccount: string | undefined;
let mockSession: string | undefined;
let mockCanUsePrivateApi: boolean;
let mockQuery: { data?: MentionPlusFeatures; isError: boolean };
let mockOptions: {
  queryKey: readonly unknown[];
  queryFn: () => Promise<MentionPlusFeatures>;
  enabled: boolean;
  gcTime: number;
};

jest.mock('@oxy.so/services/ui/client', () => ({
  useAuth: () => ({
    user: mockAccount ? { id: mockAccount } : undefined,
    canUsePrivateApi: mockCanUsePrivateApi,
  }),
  useOxy: () => ({ activeSessionId: mockSession }),
}));
jest.mock('@tanstack/react-query', () => ({
  useQuery: (options: typeof mockOptions) => {
    mockOptions = options;
    return mockQuery;
  },
}));
jest.mock('@/utils/api', () => ({
  api: { get: (path: string) => mockPrivateGet(path) },
  publicApi: { get: (path: string) => mockPublicGet(path) },
}));

const plus: MentionPlusFeatures = {
  accountId: 'account-a',
  enforced: true,
  hasPlus: true,
  canSchedule: true,
  editWindowMinutes: PLUS_POST_EDIT_MINUTES,
};
const beforeLaunch: MentionPlusFeatures = {
  accountId: null,
  enforced: false,
  hasPlus: false,
  canSchedule: true,
  editWindowMinutes: FREE_POST_EDIT_MINUTES,
};

let result: ReturnType<typeof useMentionPlusFeatures>;
let renderer: TestRenderer.ReactTestRenderer;
function Probe({ enabled }: { enabled?: boolean }) {
  result = useMentionPlusFeatures(enabled);
  return null;
}

beforeEach(() => {
  jest.resetAllMocks();
  mockAccount = 'account-a';
  mockSession = 'session-a';
  mockCanUsePrivateApi = true;
  mockQuery = { isError: false, data: plus };
  mockPrivateGet.mockResolvedValue({ data: plus });
  mockPublicGet.mockResolvedValue({ data: beforeLaunch });
});
afterEach(() => {
  act(() => renderer?.unmount());
});

it('reads the private policy under the verified account and session cache key', async () => {
  act(() => {
    renderer = TestRenderer.create(<Probe />);
  });
  expect(result).toEqual(plus);
  expect(mockOptions).toMatchObject({
    queryKey: ['viewer', 'account-a', 'mention-plus-features', 'session-a'],
    enabled: true,
    gcTime: 0,
  });
  await expect(mockOptions.queryFn()).resolves.toEqual(plus);
  expect(mockPrivateGet).toHaveBeenCalledWith('/plus/features');
  expect(mockPublicGet).not.toHaveBeenCalled();

  mockAccount = 'account-b';
  mockSession = 'session-b';
  mockQuery = { isError: false };
  act(() => renderer.update(<Probe />));
  expect(mockOptions.queryKey).toEqual([
    'viewer',
    'account-b',
    'mention-plus-features',
    'session-b',
  ]);
  expect(result).toBeUndefined();
  await expect(mockOptions.queryFn()).rejects.toThrow('Mention Plus viewer changed');
});

it.each([
  [false, 'session-a', 'account-a'],
  [true, undefined, 'account-a'],
  [true, 'session-a', undefined],
])(
  'uses the public policy without a ready viewer (%s, %s, %s)',
  async (ready, session, account) => {
    mockCanUsePrivateApi = ready;
    mockSession = session;
    mockAccount = account;
    mockQuery = { isError: false, data: beforeLaunch };
    act(() => {
      renderer = TestRenderer.create(<Probe />);
    });

    expect(mockOptions.queryKey).toEqual(['viewer', 'anon', 'mention-plus-features', null]);
    await expect(mockOptions.queryFn()).resolves.toEqual(beforeLaunch);
    expect(result).toEqual(beforeLaunch);
    expect(mockPublicGet).toHaveBeenCalledWith('/plus/features');
    expect(mockPrivateGet).not.toHaveBeenCalled();
  },
);

it('drops cached Plus privileges on an error after launch and preserves the off policy', () => {
  mockQuery = { isError: true, data: plus };
  act(() => {
    renderer = TestRenderer.create(<Probe />);
  });
  expect(result).toEqual({
    ...plus,
    hasPlus: false,
    canSchedule: false,
    editWindowMinutes: FREE_POST_EDIT_MINUTES,
  });

  const cachedOffPolicy = { ...beforeLaunch, accountId: plus.accountId };
  mockQuery = { isError: true, data: cachedOffPolicy };
  act(() => renderer.update(<Probe />));
  expect(result).toEqual(cachedOffPolicy);

  mockQuery = { isError: true };
  act(() => renderer.update(<Probe enabled={false} />));
  expect(result).toBeUndefined();
  expect(mockOptions.enabled).toBe(false);
});
