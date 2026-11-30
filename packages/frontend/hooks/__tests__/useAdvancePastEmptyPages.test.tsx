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
const render = (props: Partial<Props> = {}) =>
  act(() => {
    const element = <Probe {...IDLE} {...props} />;
    if (tree) tree.update(element);
    else tree = TestRenderer.create(element);
  });
/** One page that arrived empty: the feed read, then went idle again. */
const emptyPage = (props: Partial<Props> = {}) => {
  render({ ...props, isLoading: true });
  render(props);
};

beforeAll(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
});
beforeEach(() => loadMore.mockClear());
afterEach(() => {
  act(() => tree.unmount());
  tree = undefined as unknown as TestRenderer.ReactTestRenderer;
});

it('asks for the next page of an empty list that continues', () => {
  render();
  expect(loadMore).toHaveBeenCalledTimes(1);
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
