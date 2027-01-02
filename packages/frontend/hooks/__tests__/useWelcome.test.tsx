import { createRef, useImperativeHandle } from 'react';
import TestRenderer, { act } from 'react-test-renderer';
import { signInAs, signOutForTests } from '@/test-support/accountScope';
import { onlineManager, QueryClientProvider } from '@tanstack/react-query';
import { useAuth } from '@oxy.so/services/ui/client';
import { queryClient } from '@/lib/queryClient';
import { authenticatedClient } from '@/utils/api';
import { useCompleteWelcome, useWelcomeStatus } from '../useWelcome';

jest.mock('@oxy.so/services/ui/client', () => ({ useAuth: jest.fn() }));
jest.mock('@/utils/api', () => ({
  authenticatedClient: { get: jest.fn(), post: jest.fn() },
  isNotFoundError: () => false,
}));

const result = createRef<{
  status: ReturnType<typeof useWelcomeStatus>;
  complete: ReturnType<typeof useCompleteWelcome>;
}>();

function Probe() {
  const status = useWelcomeStatus();
  const complete = useCompleteWelcome();
  useImperativeHandle(result, () => ({ status, complete }));
  return null;
}

async function settle() {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 20));
  });
}

async function render() {
  await act(async () => {
    TestRenderer.create(
      <QueryClientProvider client={queryClient}>
        <Probe />
      </QueryClientProvider>,
    );
  });
  await settle();
}

describe('useWelcome', () => {
  beforeAll(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  });
  beforeEach(() => {
    signInAs('viewer-a');
    (useAuth as jest.Mock).mockReturnValue({
      canUsePrivateApi: true,
      user: { id: 'viewer-a' },
      oxyServices: { http: { getSessionEpoch: () => 1 } },
    });
  });
  afterEach(() => {
    queryClient.clear();
    signOutForTests();
    onlineManager.setOnline(true);
    jest.clearAllMocks();
  });

  it('needs the flow only when the server says it is unfinished, until it is completed', async () => {
    (authenticatedClient.get as jest.Mock).mockResolvedValue({
      data: { welcomeCompletedAt: null },
    });
    (authenticatedClient.post as jest.Mock).mockResolvedValue({
      data: { welcomeCompletedAt: '2026-11-04T00:00:00.000Z' },
    });
    await render();
    expect(result.current?.status.needsWelcome).toBe(true);

    await act(async () => {
      await result.current?.complete.mutateAsync();
    });
    await settle();
    expect(authenticatedClient.post).toHaveBeenCalledWith('/profile/settings/welcome');
    expect(result.current?.status.needsWelcome).toBe(false);
  });

  it('never sends a finished account or one served by a server without the field', async () => {
    (authenticatedClient.get as jest.Mock).mockResolvedValue({
      data: { welcomeCompletedAt: '2026-01-01T00:00:00.000Z' },
    });
    await render();
    expect(result.current?.status.needsWelcome).toBe(false);

    queryClient.clear();
    (authenticatedClient.get as jest.Mock).mockResolvedValue({ data: {} });
    await render();
    expect(result.current?.status.needsWelcome).toBe(false);
  });

  it('lets a failed write go for this session', async () => {
    (authenticatedClient.get as jest.Mock).mockResolvedValue({
      data: { welcomeCompletedAt: null },
    });
    (authenticatedClient.post as jest.Mock).mockRejectedValue(new Error('offline'));
    await render();
    expect(result.current?.status.needsWelcome).toBe(true);
    await act(async () => {
      await result.current?.complete.mutateAsync().catch(() => undefined);
    });
    await settle();
    expect(result.current?.status.needsWelcome).toBe(false);
  });

  it('ignores a stale completion after the active account changes', async () => {
    (authenticatedClient.get as jest.Mock).mockResolvedValue({
      data: { welcomeCompletedAt: null },
    });
    await render();
    const complete = result.current?.complete.mutateAsync;
    if (!complete) throw new Error('Expected Welcome to be mounted');
    signInAs('viewer-b');
    await act(async () => {
      await complete();
    });
    await settle();
    expect(authenticatedClient.post).not.toHaveBeenCalled();
    expect(result.current?.status.needsWelcome).toBe(true);
  });

  it('keeps a new session untouched if the old session finishes in flight', async () => {
    let epoch = 1;
    (useAuth as jest.Mock).mockReturnValue({
      canUsePrivateApi: true,
      user: { id: 'viewer-a' },
      oxyServices: { http: { getSessionEpoch: () => epoch } },
    });
    (authenticatedClient.get as jest.Mock).mockResolvedValue({
      data: { welcomeCompletedAt: null },
    });
    (authenticatedClient.post as jest.Mock).mockImplementationOnce(async () => {
      epoch++;
      return { data: { welcomeCompletedAt: '2026-11-04T00:00:00.000Z' } };
    });
    await render();
    await act(async () => {
      await result.current?.complete.mutateAsync();
    });
    await settle();
    expect(authenticatedClient.post).toHaveBeenCalledTimes(1);
    expect(result.current?.status.needsWelcome).toBe(true);
  });

  it('finishes offline without queuing a completion for a later account', async () => {
    (authenticatedClient.get as jest.Mock).mockResolvedValue({
      data: { welcomeCompletedAt: null },
    });
    await render();
    onlineManager.setOnline(false);
    await act(async () => {
      await result.current?.complete.mutateAsync();
    });
    await settle();
    expect(result.current?.status.needsWelcome).toBe(false);
    signInAs('viewer-b');
    onlineManager.setOnline(true);
    await settle();
    expect(authenticatedClient.post).not.toHaveBeenCalled();
  });
});
