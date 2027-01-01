import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import TestRenderer, { act } from 'react-test-renderer';
import { useCanPost, usePostingAccess } from '@/hooks/useCanPost';
import { viewerQueryKeys } from '@/lib/viewerQueryKeys';
import { waitUntil } from '@/test-support/waitUntil';
import { PostingAccessProvider } from '../PostingAccessProvider';

const mockAuth: { user: { id: string } | null; canUsePrivateApi: boolean } = {
  user: null,
  canUsePrivateApi: false,
};
const mockGet = jest.fn();
jest.mock('@oxy.so/services/ui/client', () => ({ useAuth: () => mockAuth }));
jest.mock('@/utils/api', () => ({ api: { get: (...args: unknown[]) => mockGet(...args) } }));

const restricted = { canPost: false, appealUrl: 'https://accounts.oxy.so/appeal' };
const open = { canPost: true, appealUrl: null };
let client: QueryClient;
let renderer: TestRenderer.ReactTestRenderer | undefined;
let seen: ReturnType<typeof usePostingAccess> | undefined;
const rows: boolean[] = [];
const posts = Array.from({ length: 50 }, (_, id) => ({ id }));

function Composer() {
  seen = usePostingAccess();
  return null;
}

function Row({ index }: { index: number }) {
  rows[index] = useCanPost();
  return null;
}

function render() {
  const tree = (
    <QueryClientProvider client={client}>
      <PostingAccessProvider>
        <Composer />
        {posts.map((post) => (
          <Row key={post.id} index={post.id} />
        ))}
      </PostingAccessProvider>
    </QueryClientProvider>
  );
  act(() => {
    if (renderer) renderer.update(tree);
    else renderer = TestRenderer.create(tree);
  });
}

beforeEach(() => {
  mockGet.mockReset();
  mockAuth.user = { id: 'a' };
  mockAuth.canUsePrivateApi = true;
  client = new QueryClient({ defaultOptions: { queries: { gcTime: 0 } } });
  rows.length = 0;
  seen = undefined;
});

afterEach(() => {
  act(() => renderer?.unmount());
  renderer = undefined;
  client.clear();
});

it('shares one observer and one request across the composer and every visible row', async () => {
  mockGet.mockResolvedValueOnce({ data: { data: restricted } });
  render();
  await waitUntil(() => seen?.canPost === false, 'restricted posting');
  expect(seen).toEqual(restricted);
  expect(rows).toEqual(Array(50).fill(false));
  expect(mockGet).toHaveBeenCalledTimes(1);
  expect(mockGet).toHaveBeenCalledWith('/ethos/standing');
  const queryKey = viewerQueryKeys.ethosStanding('a');
  expect(client.getQueryCache().find({ queryKey })?.getObserversCount()).toBe(1);

  mockGet.mockRejectedValueOnce(new Error('temporarily offline'));
  await act(async () => {
    await client.invalidateQueries({ queryKey });
  });
  expect(client.getQueryState(queryKey)?.status).toBe('error');
  expect(mockGet).toHaveBeenCalledTimes(2);
  expect(seen).toEqual(restricted);

  mockGet.mockResolvedValueOnce({ data: { canPost: false, scoringEnabled: false } });
  await act(async () => {
    await client.invalidateQueries({ queryKey });
  });
  await waitUntil(() => seen?.canPost === true, 'scoring disabled');
  expect(seen).toEqual(open);
  expect(rows).toEqual(Array(50).fill(true));
});

it('keeps the restriction when the server offers no appeal link', async () => {
  mockGet.mockResolvedValueOnce({ data: { scoringEnabled: true, canPost: false } });
  render();
  await waitUntil(() => seen?.canPost === false, 'no appeal URL');
  expect(seen).toEqual({ canPost: false, appealUrl: null });
});

it('never reads privately before sign-in or gives a new viewer a previous appeal URL', async () => {
  mockAuth.user = null;
  mockAuth.canUsePrivateApi = false;
  render();
  expect(seen).toEqual(open);
  mockAuth.user = { id: 'a' };
  render();
  expect(mockGet).not.toHaveBeenCalled();

  mockGet.mockResolvedValueOnce({ data: restricted });
  mockAuth.canUsePrivateApi = true;
  render();
  await waitUntil(() => seen?.canPost === false, 'session ready');
  expect(seen).toEqual(restricted);
  mockAuth.canUsePrivateApi = false;
  render();
  expect(seen).toEqual(open);

  mockAuth.user = { id: 'b' };
  mockAuth.canUsePrivateApi = true;
  mockGet.mockResolvedValueOnce({ data: { scoringEnabled: true } });
  render();
  expect(seen).toEqual(open);
  const key = viewerQueryKeys.ethosStanding('b');
  await waitUntil(() => client.getQueryState(key)?.status === 'success', 'new viewer');
  expect(mockGet).toHaveBeenCalledTimes(2);
  expect(rows).toEqual(Array(50).fill(true));
});

it('stays open without an explicit denial even when the first read fails', async () => {
  mockGet.mockRejectedValueOnce(new Error('offline'));
  render();
  const key = viewerQueryKeys.ethosStanding('a');
  await waitUntil(() => client.getQueryState(key)?.status === 'error', 'failed standing');
  expect(client.getQueryState(key)?.error).toEqual(new Error('offline'));
  expect(seen).toEqual(open);
  expect(mockGet).toHaveBeenCalledTimes(1);
});
