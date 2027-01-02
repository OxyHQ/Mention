import { QueryClientProvider } from '@tanstack/react-query';
import type { FaircoinHistory, FaircoinMarket } from '@mention/shared-types';
import TestRenderer, { act } from 'react-test-renderer';
import { queryClient } from '@/lib/queryClient';
import { publicQueryKeys } from '@/lib/viewerQueryKeys';
import { formatters, pricePoints, priceUnit, sinceStart } from '../formatMarket';
import { useMarket, usePriceHistory } from '../useMarket';

const mockRead = jest.fn();
const mockOff = jest.fn();
const mockObserve = jest.fn().mockReturnValue(mockOff);
jest.mock('@/utils/api', () => ({
  publicClient: { get: (...args: unknown[]) => mockRead(...args) },
}));
jest.mock('@/services/publicRealtimeService', () => ({
  publicRealtimeService: { watchMarket: (handler: unknown) => mockObserve(handler) },
}));
jest.mock('@/lib/queryClient', () => {
  const { QueryClient } = jest.requireActual('@tanstack/react-query');
  return { queryClient: new QueryClient({ defaultOptions: { queries: { gcTime: Infinity } } }) };
});

const market: FaircoinMarket = {
  name: 'FairCoin',
  symbol: 'FAIR',
  price: { USD: 2, EUR: 1 },
  change24h: 3,
  marketCapUsd: null,
  volume24hUsd: null,
  liquidityUsd: null,
  circulatingSupply: 3000,
  totalSupply: null,
  blockHeight: null,
  masternodeCount: null,
  updatedAt: '2026-01-03T00:00:00Z',
};
const history: FaircoinHistory = {
  range: '1d',
  hasVolume: true,
  updatedAt: '2026-01-02T00:00:00Z',
  points: [
    { at: '2026-01-01T00:00:00Z', usd: 1, volumeUsd: 4 },
    { at: '2026-01-02T00:00:00Z', usd: 1.5, volumeUsd: null },
  ],
};

it('matches the price unit, filters invalid samples and never appends a stale quote', () => {
  expect(priceUnit(market, 'EUR')).toEqual({ currency: 'EUR', value: 1, rate: 0.5 });
  for (const EUR of [null, 0, NaN])
    expect(priceUnit({ ...market, price: { USD: 2, EUR } }, 'EUR').currency).toBe('USD');
  expect(priceUnit(market, 'CAD').currency).toBe('USD');
  const samples = {
    ...history,
    points: [
      ...history.points,
      history.points[0],
      { ...history.points[0], at: 'bad date' },
      { ...history.points[1], at: '2026-01-04T00:00:00Z', usd: NaN },
    ],
  };
  const points = pricePoints(samples, market, 0.5, 'es');
  expect(points.map((p) => p.value)).toEqual([0.5, 0.75, 1]);
  expect(points[0].volume).toBe(4);
  expect(points[1].volume).toBeNull();
  expect(
    pricePoints({ ...history, range: 'all' }, { ...market, updatedAt: history.updatedAt }, 1, 'ca'),
  ).toHaveLength(2);
  expect(pricePoints(undefined, market, 1, 'en')).toHaveLength(0);
  expect(sinceStart(1.5, 1)).toBe(50);
  expect(sinceStart(1, 0)).toBeNull();
});

it('keeps missing values distinct from zero and a percentage distinct from a ratio', () => {
  const f = formatters('en-US', 'USD');
  expect(f.price(1.21374)).toBe('$1.2137');
  expect(f.change(-3.21)).toBe('-3.21%');
  expect(f.change(0)).toBe('0%');
  expect(f.dollars(null)).toBe('—');
  expect(f.dollars(0)).toBe('$0');
  expect(f.supply(NaN)).toBe('—');
  expect(f.supply(3000)).toBe('⊜3K');
});

function Quote({ focused }: { focused: boolean }) {
  useMarket(focused);
  return null;
}
function Chart({ range }: { range: '1d' | '1m' }) {
  usePriceHistory(range, true);
  return null;
}
const key = [...publicQueryKeys.faircoin(), 'market'];
let renderer: TestRenderer.ReactTestRenderer | undefined;
async function renderQuotes(focused: boolean, range?: '1d' | '1m') {
  const tree = (
    <QueryClientProvider client={queryClient}>
      <Quote focused={focused} />
      <Quote focused={focused} />
      {range && <Chart range={range} />}
    </QueryClientProvider>
  );
  await act(async () => {
    if (renderer) renderer.update(tree);
    else renderer = TestRenderer.create(tree);
  });
}
afterEach(() => {
  act(() => renderer?.unmount());
  renderer = undefined;
  queryClient.clear();
  jest.clearAllMocks();
});

it('shares the HTTP and socket read, keeps histories separate and releases on blur', async () => {
  mockRead.mockImplementation(async (path: string, options: { params: { range?: string } }) =>
    path.endsWith('/history')
      ? { data: { history: { ...history, range: options.params.range } } }
      : { data: { market } },
  );
  await renderQuotes(false);
  expect(mockRead).not.toHaveBeenCalled();
  await renderQuotes(true, '1d');
  expect(mockObserve).toHaveBeenCalledTimes(1);
  expect(mockRead).toHaveBeenCalledTimes(2);
  expect(queryClient.getQueryData(key)).toEqual(market);
  await renderQuotes(true, '1m');
  expect(mockRead).toHaveBeenCalledTimes(3);
  for (const range of ['1d', '1m']) {
    expect(
      queryClient.getQueryData([...publicQueryKeys.faircoin(), 'history', range]),
    ).toMatchObject({ range });
  }
  await renderQuotes(false);
  expect(mockOff).toHaveBeenCalledTimes(1);
});

it('handles a notification during the first read and ignores stale or duplicate notices', async () => {
  let finish!: (value: unknown) => void;
  const newer = { ...market, updatedAt: '2026-01-04T00:00:00Z' };
  mockRead
    .mockReturnValueOnce(
      new Promise((r) => {
        finish = r;
      }),
    )
    .mockResolvedValue({ data: { market: newer } });
  await renderQuotes(true);
  const notify = mockObserve.mock.calls[0][0];
  await act(async () => {
    notify(newer.updatedAt);
    finish({ data: { market } });
  });
  expect(queryClient.getQueryData(key)).toEqual(newer);
  expect(mockRead).toHaveBeenCalledTimes(2);
  expect(mockRead.mock.calls[1][1].params).toEqual({ at: newer.updatedAt });
  await act(async () => {
    notify(market.updatedAt);
    notify('invalid');
    notify(newer.updatedAt);
  });
  expect(mockRead).toHaveBeenCalledTimes(2);
  mockRead.mockResolvedValue({ data: { market } });
  await act(async () => {
    notify();
  });
  expect(mockRead).toHaveBeenCalledTimes(3);
  expect(queryClient.getQueryData(key)).toEqual(newer);
});
