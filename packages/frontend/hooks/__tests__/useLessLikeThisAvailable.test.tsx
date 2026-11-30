import TestRenderer, { act } from 'react-test-renderer';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { useLessLikeThisAvailable } from '../useLessLikeThisAvailable';

/** Who is offered "show less like this", and when the server is asked at all. */

const mockAvailability = jest.fn();
const mockAuth: { user: { id: string } | null; canUsePrivateApi: boolean } = {
  user: { id: 'viewer-1' },
  canUsePrivateApi: true,
};

jest.mock('@/services/lessLikeThisService', () => ({
  lessLikeThisService: { availability: () => mockAvailability() },
}));
jest.mock('@oxy.so/services/ui/client', () => ({ useAuth: () => mockAuth }));
jest.mock('@oxy.so/core/logger', () => ({
  createLogger: () => ({ error: jest.fn(), warn: jest.fn(), debug: jest.fn(), info: jest.fn() }),
}));

let latest: boolean | undefined;
let renderer: TestRenderer.ReactTestRenderer | undefined;
let client: QueryClient;

async function render(wanted: boolean) {
  function Probe() {
    latest = useLessLikeThisAvailable(wanted);
    return null;
  }
  client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  await act(async () => {
    renderer = TestRenderer.create(
      <QueryClientProvider client={client}>
        <Probe />
      </QueryClientProvider>,
    );
  });
  // React Query notifies its subscribers on a macrotask.
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
}

beforeEach(() => {
  jest.clearAllMocks();
  mockAuth.user = { id: 'viewer-1' };
  mockAuth.canUsePrivateApi = true;
});
afterEach(() => {
  act(() => renderer?.unmount());
  client.clear();
});

it('offers it where it is wanted and the server says so', async () => {
  mockAvailability.mockResolvedValue(true);
  await render(true);
  expect(latest).toBe(true);
});

it('asks nothing where it would never be shown, or signed out', async () => {
  await render(false);
  expect(latest).toBe(false);
  mockAuth.user = null;
  mockAuth.canUsePrivateApi = false;
  await render(true);
  expect(latest).toBe(false);
  expect(mockAvailability).not.toHaveBeenCalled();
});

it('offers nothing when the answer cannot be had', async () => {
  mockAvailability.mockRejectedValue(new Error('offline'));
  await render(true);
  expect(latest).toBe(false);
});
