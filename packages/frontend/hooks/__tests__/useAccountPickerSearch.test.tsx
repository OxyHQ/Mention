import type { User } from '@oxy.so/core';
import TestRenderer, { act } from 'react-test-renderer';
import { useAccountPickerSearch } from '../useAccountPickerSearch';

const mockSearch = jest.fn();
const mockOxyServices = { users: { search: mockSearch } };
jest.mock('@oxy.so/services/ui/client', () => ({
  useAuth: () => ({ oxyServices: mockOxyServices, user: { id: 'viewer' } }),
}));

function mountSearch() {
  let current!: ReturnType<typeof useAccountPickerSearch>;
  function Harness() {
    current = useAccountPickerSearch(8);
    return null;
  }

  let tree!: TestRenderer.ReactTestRenderer;
  act(() => {
    tree = TestRenderer.create(<Harness />);
  });

  return { get: () => current, unmount: () => act(() => tree.unmount()) };
}

async function debounce() {
  await act(async () => {
    jest.advanceTimersByTime(300);
  });
}

beforeEach(() => {
  jest.useFakeTimers();
  mockSearch.mockReset();
});

afterEach(() => {
  jest.useRealTimers();
});

it('separates idle, pending, empty, and failed account searches', async () => {
  mockSearch.mockRejectedValueOnce(new Error('unavailable')).mockResolvedValueOnce({ data: [] });
  const picker = mountSearch();
  expect(picker.get()).toMatchObject({ loading: false, failed: false, results: [] });

  act(() => picker.get().setSearch(' alex '));
  expect(picker.get()).toMatchObject({ loading: true, failed: false });
  await debounce();
  expect(mockSearch).toHaveBeenCalledWith('alex', { limit: 8 });
  expect(picker.get()).toMatchObject({ loading: false, failed: true });

  act(() => picker.get().retry());
  expect(picker.get()).toMatchObject({ loading: true, failed: false });
  await debounce();
  expect(picker.get()).toMatchObject({ loading: false, failed: false, results: [] });

  picker.unmount();
});

it('ignores a response from the previous query and clears results when emptied', async () => {
  let finishFirst!: (response: { data: Pick<User, 'id'>[] }) => void;
  mockSearch
    .mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finishFirst = resolve;
        }),
    )
    .mockResolvedValueOnce({ data: [{ id: 'new-match' }] });
  const picker = mountSearch();

  act(() => picker.get().setSearch('first'));
  await debounce();
  act(() => picker.get().setSearch('second'));
  await debounce();
  await act(async () => finishFirst({ data: [{ id: 'old-match' }] }));
  expect(picker.get().results).toEqual([{ id: 'new-match' }]);

  act(() => picker.get().setSearch(''));
  expect(picker.get()).toMatchObject({ loading: false, failed: false, results: [] });
  picker.unmount();
});
