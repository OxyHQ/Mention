import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { TrustBadge } from '@oxy.so/bloom/trust-badge';
import TestRenderer, { act } from 'react-test-renderer';
import { waitUntil } from '@/test-support/waitUntil';
import { publicQueryKeys } from '@/lib/viewerQueryKeys';
import { AccountTrustBadge } from '../AccountTrustBadge';
import { showTrustInfo } from '../TrustInfoDialog';

const mockGet = jest.fn();
jest.mock('@/utils/api', () => ({ publicApi: { get: (...args: unknown[]) => mockGet(...args) } }));
jest.mock('@oxy.so/bloom/trust-badge', () => ({ TrustBadge: () => null }));
jest.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
jest.mock('../TrustInfoDialog', () => ({ showTrustInfo: jest.fn() }));

let client: QueryClient;
let tree: TestRenderer.ReactTestRenderer | undefined;
function render(accountId?: string, score = 100) {
  const badges = (
    <QueryClientProvider client={client}>
      <AccountTrustBadge accountId={accountId} score={score} />
      <AccountTrustBadge accountId={accountId} score={score} interactive={false} />
    </QueryClientProvider>
  );
  act(() => {
    if (tree) tree.update(badges);
    else tree = TestRenderer.create(badges);
  });
}
const seals = () => tree?.root.findAllByType(TrustBadge) ?? [];
const variants = () => seals().map((seal) => seal.props.variant);

beforeEach(() => {
  jest.clearAllMocks();
  client = new QueryClient({ defaultOptions: { queries: { gcTime: 0 } } });
});
afterEach(() => {
  act(() => tree?.unmount());
  client.clear();
  tree = undefined;
});

it('shares a public check, reads the response envelope and resets the appearance on author change', async () => {
  // The helper returns the HTTP body as data. The route returns { data: { enabled, gold } }.
  mockGet.mockResolvedValueOnce({ data: { data: { enabled: true, gold: true } } });
  render('author-a');
  await waitUntil(() => variants()[0] === 'gold', 'gold Ethos check');
  expect(variants()).toEqual(['gold', 'gold']);
  expect(mockGet).toHaveBeenCalledTimes(1);
  expect(mockGet).toHaveBeenCalledWith('/profile/badge/author-a');
  seals()[0].props.onPress();
  expect(showTrustInfo).toHaveBeenCalledWith({ score: 100 });
  expect(seals()[1].props.onPress).toBeUndefined();

  mockGet.mockResolvedValueOnce({ data: { data: { enabled: false, gold: true } } });
  render('author-b');
  expect(variants()).toEqual(['standard', 'standard']);
  await waitUntil(
    () => client.getQueryState(publicQueryKeys.ethosCheck('author-b'))?.status === 'success',
    'disabled appearance',
  );
  expect(variants()).toEqual(['standard', 'standard']);
  expect(mockGet).toHaveBeenCalledTimes(2);
});

it('avoids a request for an ineligible score or missing account and falls back on an unavailable check', async () => {
  render('author', 0);
  expect(seals()).toHaveLength(0);
  render('author', 99);
  expect(variants()).toEqual(['standard', 'standard']);
  render();
  expect(mockGet).not.toHaveBeenCalled();
  mockGet.mockRejectedValueOnce(new Error('unavailable'));
  render('author');
  await waitUntil(
    () => client.getQueryState(publicQueryKeys.ethosCheck('author'))?.status === 'error',
    'unavailable check',
  );
  expect(variants()).toEqual(['standard', 'standard']);
  expect(mockGet).toHaveBeenCalledTimes(1);
});
