import TestRenderer, { act } from 'react-test-renderer';
import type { MentionPlusFeatures } from '@mention/shared-types/post';
import { useMentionColorViewer } from '../useMentionColorViewer';

const mockMe = jest.fn();
let mockAuth: {
  user?: { id: string; username: string };
  canUsePrivateApi: boolean;
  activeSessionId: string;
} = {
  user: { id: 'a', username: 'ada' },
  canUsePrivateApi: true,
  activeSessionId: 'session-a',
};
let mockQuery: { data?: unknown; isError: boolean } = { isError: false };
let mockPlus: MentionPlusFeatures | undefined;
jest.mock('../useMentionPlusFeatures', () => ({ useMentionPlusFeatures: () => mockPlus }));
type QueryState = { status: 'pending' | 'error' | 'success'; data?: unknown };
interface QueryOptions {
  queryKey: readonly unknown[];
  gcTime: number;
  staleTime: number;
  enabled: boolean;
  queryFn: () => Promise<unknown>;
  refetchInterval: (entry: { state: QueryState }) => number;
  refetchOnWindowFocus: string;
}
let mockOptions: QueryOptions;
jest.mock('@oxy.so/services/ui/client', () => ({
  useAuth: () => ({ ...mockAuth, oxyServices: { users: { me: mockMe } } }),
  useOxy: () => mockAuth,
}));
jest.mock('@tanstack/react-query', () => ({
  useQuery: (options: QueryOptions) => {
    mockOptions = options;
    return mockQuery;
  },
}));
jest.mock('@oxy.so/bloom/theme', () => ({
  FREE_COLOR_NAMES: ['blue'],
  HANDLE_COLOR_NAMES: ['oxy'],
  PREMIUM_COLOR_NAMES: ['mono'],
}));
let viewer: ReturnType<typeof useMentionColorViewer>;
let renders = 0;
function Probe() {
  renders += 1;
  viewer = useMentionColorViewer();
  return null;
}

describe('Mention capability read isolation', () => {
  let renderer: TestRenderer.ReactTestRenderer;
  beforeEach(() => {
    jest.useFakeTimers();
    renders = 0;
    mockMe.mockReset();
    mockAuth = {
      user: { id: 'a', username: 'ada' },
      canUsePrivateApi: true,
      activeSessionId: 'session-a',
    };
    mockQuery = { isError: false };
    mockPlus = undefined;
  });
  afterEach(() => {
    act(() => renderer?.unmount());
    jest.useRealTimers();
  });

  it('switches from legacy personalization to the canonical Plus grant at launch', () => {
    mockQuery = {
      isError: false,
      data: { id: 'a', personalization: { mentionMono: { allowed: true, expiresAt: null } } },
    };
    mockPlus = {
      accountId: 'a',
      enforced: false,
      hasPlus: false,
      canSchedule: true,
      editWindowMinutes: 30,
    };
    act(() => {
      renderer = TestRenderer.create(<Probe />);
    });
    expect(viewer.mentionMono).toBe(true);

    mockPlus = { ...mockPlus, enforced: true };
    act(() => renderer.update(<Probe />));
    expect(viewer.mentionMono).toBe(false);
    expect(mockOptions.enabled).toBe(false);

    mockQuery = { isError: false };
    mockPlus = { ...mockPlus, hasPlus: true };
    act(() => renderer.update(<Probe />));
    expect(viewer.mentionMono).toBe(true);
  });
  it('keys private reads by account and session, excludes persisted capability cache, and checks response ownership', async () => {
    act(() => {
      renderer = TestRenderer.create(<Probe />);
    });
    expect(mockOptions.queryKey).toEqual([
      'viewer',
      'a',
      'mention-personalization',
      'session-a',
      true,
    ]);
    expect(mockOptions.gcTime).toBe(0);
    const sameViewer = {
      id: 'a',
      personalization: { mentionMono: { allowed: true, expiresAt: null } },
    };
    mockMe.mockResolvedValueOnce(sameViewer).mockResolvedValueOnce({ id: 'b' });
    await expect(mockOptions.queryFn()).resolves.toBe(sameViewer);
    await expect(mockOptions.queryFn()).rejects.toThrow('subject changed');
    expect(mockMe).toHaveBeenCalledWith({ cache: false });
    mockQuery = {
      isError: false,
      data: { id: 'a', personalization: { mentionMono: { allowed: true, expiresAt: null } } },
    };
    mockAuth = {
      user: { id: 'b', username: 'bea' },
      activeSessionId: 'session-b',
      canUsePrivateApi: true,
    };
    act(() => renderer.update(<Probe />));
    expect(mockOptions.queryKey).toEqual([
      'viewer',
      'b',
      'mention-personalization',
      'session-b',
      true,
    ]);
    expect(viewer.mentionMono).toBe(false);
  });

  it('blocks private reads during a transition that has no viewer', async () => {
    mockAuth.user = undefined;
    mockQuery = {
      isError: false,
      data: { id: 'a', personalization: { mentionMono: { allowed: true, expiresAt: null } } },
    };
    act(() => {
      renderer = TestRenderer.create(<Probe />);
    });

    expect(mockOptions.enabled).toBe(false);
    expect(viewer.mentionMono).toBe(false);
    // A manual React Query refetch can invoke even a disabled query.
    await expect(mockOptions.queryFn()).rejects.toThrow('subject unavailable');
    expect(mockMe).not.toHaveBeenCalled();
  });

  it('drops granted mono at expiry and on cancellation/error/sign-out', () => {
    mockQuery = {
      isError: false,
      data: {
        id: 'a',
        personalization: {
          mentionMono: { allowed: true, expiresAt: new Date(Date.now() + 1000).toISOString() },
        },
      },
    };
    act(() => {
      renderer = TestRenderer.create(<Probe />);
    });
    expect(viewer.mentionMono).toBe(true);
    act(() => jest.advanceTimersByTime(1000));
    expect(viewer.mentionMono).toBe(false);
    mockQuery = {
      isError: false,
      data: { id: 'a', personalization: { mentionMono: { allowed: false, expiresAt: null } } },
    };
    act(() => renderer.update(<Probe />));
    expect(viewer.mentionMono).toBe(false);
    mockQuery = {
      isError: true,
      data: { id: 'a', personalization: { mentionMono: { allowed: true, expiresAt: null } } },
    };
    act(() => renderer.update(<Probe />));
    expect(viewer.mentionMono).toBe(false);
    mockAuth.canUsePrivateApi = false;
    act(() => renderer.update(<Probe />));
    expect(mockOptions.enabled).toBe(false);
    expect(viewer.mentionMono).toBe(false);
  });

  it('only slows background polling after a successful denial for the active account', () => {
    act(() => {
      renderer = TestRenderer.create(<Probe />);
    });
    const intervalFor = (state: QueryState) => mockOptions.refetchInterval({ state });
    const data = (id: string, allowed: boolean, expiresAt: string | null = null) => ({
      id,
      personalization: { mentionMono: { allowed, expiresAt } },
    });

    expect(intervalFor({ status: 'pending' })).toBe(15_000);
    expect(intervalFor({ status: 'error', data: data('a', true) })).toBe(15_000);
    expect(intervalFor({ status: 'success', data: data('b', false) })).toBe(15_000);
    expect(intervalFor({ status: 'success', data: data('a', true) })).toBe(15_000);
    expect(intervalFor({ status: 'success', data: data('a', false) })).toBe(60_000);
    expect(intervalFor({ status: 'success', data: { id: 'a' } })).toBe(60_000);
    expect(
      intervalFor({
        status: 'success',
        data: data('a', true, new Date(Date.now() - 1).toISOString()),
      }),
    ).toBe(60_000);
    expect(mockOptions.refetchOnWindowFocus).toBe('always');
    expect(mockOptions.staleTime).toBe(0);
  });

  it('does not render or schedule a timer for a grant without an expiry', () => {
    mockQuery = {
      isError: false,
      data: { id: 'a', personalization: { mentionMono: { allowed: true, expiresAt: null } } },
    };
    act(() => {
      renderer = TestRenderer.create(<Probe />);
    });
    const initialRenders = renders;
    expect(jest.getTimerCount()).toBe(0);
    act(() => jest.advanceTimersByTime(60_000));
    expect(renders).toBe(initialRenders);
    expect(viewer.mentionMono).toBe(true);
  });

  it('schedules long expiries safely and cancels a replaced grant', () => {
    const longDelay = 2_147_483_647 + 1_000;
    mockQuery = {
      isError: false,
      data: {
        id: 'a',
        personalization: {
          mentionMono: { allowed: true, expiresAt: new Date(Date.now() + longDelay).toISOString() },
        },
      },
    };
    act(() => {
      renderer = TestRenderer.create(<Probe />);
    });
    const initialRenders = renders;
    act(() => jest.advanceTimersByTime(longDelay - 1));
    expect(renders).toBe(initialRenders);
    expect(viewer.mentionMono).toBe(true);
    act(() => jest.advanceTimersByTime(1));
    expect(viewer.mentionMono).toBe(false);

    mockQuery = {
      isError: false,
      data: {
        id: 'a',
        personalization: {
          mentionMono: { allowed: true, expiresAt: new Date(Date.now() + 1_000).toISOString() },
        },
      },
    };
    act(() => renderer.update(<Probe />));
    expect(jest.getTimerCount()).toBe(1);
    mockAuth.canUsePrivateApi = false;
    act(() => renderer.update(<Probe />));
    expect(jest.getTimerCount()).toBe(0);
    expect(viewer.mentionMono).toBe(false);
  });
});
