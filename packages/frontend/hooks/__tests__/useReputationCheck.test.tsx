import TestRenderer, { act } from 'react-test-renderer';
import { useReputationCheck } from '../useReputationCheck';

type QueryOptions = {
  queryKey: readonly string[];
  enabled: boolean;
  queryFn: () => Promise<unknown>;
};

const mockGet = jest.fn();
let mockOptions: QueryOptions;
jest.mock('@tanstack/react-query', () => ({
  useQuery: (options: QueryOptions) => {
    mockOptions = options;
  },
}));
jest.mock('@/utils/api', () => ({
  publicApi: { get: (path: string) => mockGet(path) },
}));

function Probe({ accountId }: { accountId?: string }) {
  useReputationCheck(accountId);
  return null;
}

it('reads each account separately and skips the request when the account is unavailable', async () => {
  let renderer: TestRenderer.ReactTestRenderer | undefined;
  const gold = { enabled: true, gold: true };
  const blue = { enabled: true, gold: false };
  mockGet.mockResolvedValueOnce({ data: gold }).mockResolvedValueOnce({ data: blue });
  try {
    await act(async () => {
      renderer = TestRenderer.create(<Probe />);
    });
    const withoutAccount = mockOptions;
    expect(withoutAccount.enabled).toBe(false);
    await expect(withoutAccount.queryFn()).rejects.toThrow('An account ID is required');
    expect(mockGet).not.toHaveBeenCalled();

    await act(async () => renderer?.update(<Probe accountId="account/one" />));
    const first = mockOptions;
    expect(first.enabled).toBe(true);
    expect(first.queryKey).toEqual(['mention', 'public', 'reputation-check', 'account/one']);
    await expect(first.queryFn()).resolves.toEqual(gold);
    expect(mockGet).toHaveBeenNthCalledWith(1, '/profile/badge/account%2Fone');

    await act(async () => renderer?.update(<Probe accountId="account-two" />));
    const second = mockOptions;
    expect(second.queryKey).toEqual(['mention', 'public', 'reputation-check', 'account-two']);
    await expect(second.queryFn()).resolves.toEqual(blue);
    expect(mockGet).toHaveBeenNthCalledWith(2, '/profile/badge/account-two');
  } finally {
    await act(async () => renderer?.unmount());
  }
});
