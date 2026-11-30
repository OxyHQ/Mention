import TestRenderer, { act } from 'react-test-renderer';

import { MAX_EMPTY_PAGE_ADVANCES, useAdvancePastEmptyPages } from '../useAdvancePastEmptyPages';

const loadMore = jest.fn();
type Props = Omit<Parameters<typeof useAdvancePastEmptyPages>[0], 'loadMore'>;
const IDLE: Props = { feedKey: 'a', empty: true, hasMore: true, isLoading: false, failed: false };

function Probe(props: Props) {
  useAdvancePastEmptyPages({ ...props, loadMore });
  return null;
}

let tree: TestRenderer.ReactTestRenderer;
const commit = (props: Partial<Props> = {}) =>
  act(() => {
    const element = <Probe {...IDLE} {...props} />;
    if (tree) tree.update(element);
    else tree = TestRenderer.create(element);
  });
/** The render, then the later task the request leaves on. */
const render = (props: Partial<Props> = {}) => {
  commit(props);
  act(() => {
    jest.runOnlyPendingTimers();
  });
};
/** One page that arrived empty: the feed read, then went idle again. */
const emptyPage = (props: Partial<Props> = {}) => {
  render({ ...props, isLoading: true });
  render(props);
};

beforeAll(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
});
beforeEach(() => {
  jest.useFakeTimers();
  loadMore.mockReset();
});
afterEach(() => {
  act(() => tree.unmount());
  tree = undefined as unknown as TestRenderer.ReactTestRenderer;
  jest.useRealTimers();
});

it('asks for the next page of an empty list that continues', () => {
  render();
  expect(loadMore).toHaveBeenCalledTimes(1);
});

it('asks only after the caller has released its own gate', () => {
  let busy = true;
  const refused: boolean[] = [];
  loadMore.mockImplementation(() => refused.push(busy));

  commit();
  // What a store-backed caller does once its fetch returns.
  busy = false;
  act(() => {
    jest.runOnlyPendingTimers();
  });

  expect(refused).toEqual([false]);
});

it('reads on when a page starts and ends between two renders', async () => {
  loadMore.mockResolvedValue(undefined);
  commit();
  for (let page = 0; page < MAX_EMPTY_PAGE_ADVANCES * 2; page += 1) {
    // Nothing the hook is told changes: only its own request returns.
    await act(async () => {
      await jest.runOnlyPendingTimersAsync();
    });
  }

  expect(loadMore).toHaveBeenCalledTimes(MAX_EMPTY_PAGE_ADVANCES);
});

it.each([
  ['has rows', { empty: false }],
  ['has ended', { hasMore: false }],
  ['is reading', { isLoading: true }],
  ['failed', { failed: true }],
])('asks for nothing while the feed %s', (_label, props) => {
  render(props);
  expect(loadMore).not.toHaveBeenCalled();
});

it('stops after a bounded run of empty pages', () => {
  render();
  for (let page = 0; page < MAX_EMPTY_PAGE_ADVANCES * 2; page += 1) emptyPage();

  expect(loadMore).toHaveBeenCalledTimes(MAX_EMPTY_PAGE_ADVANCES);
});

it('starts the budget again with another feed, or once rows have shown', () => {
  render();
  for (let page = 0; page < MAX_EMPTY_PAGE_ADVANCES; page += 1) emptyPage();
  loadMore.mockClear();

  emptyPage({ feedKey: 'b' });
  expect(loadMore).toHaveBeenCalledTimes(1);

  for (let page = 0; page < MAX_EMPTY_PAGE_ADVANCES; page += 1) emptyPage({ feedKey: 'b' });
  loadMore.mockClear();
  render({ feedKey: 'b', empty: false });
  render({ feedKey: 'b' });
  expect(loadMore).toHaveBeenCalledTimes(1);
});
