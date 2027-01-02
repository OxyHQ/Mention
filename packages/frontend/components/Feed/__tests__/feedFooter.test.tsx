/**
 * A page that failed to load must not look like the end of the feed: with rows
 * on screen the footer offers to ask again, and says nothing otherwise.
 */

import TestRenderer, { act } from 'react-test-renderer';
import { FeedFooter } from '../FeedFooter';

(globalThis as { __DEV__?: boolean }).__DEV__ = false;

jest.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string) => key }),
}));
jest.mock('@oxy.so/bloom/button', () => ({ Button: 'Button' }));
jest.mock('@/components/loading/ContentSkeleton', () => ({ FeedSkeleton: 'FeedSkeleton' }));

function render(props: Partial<React.ComponentProps<typeof FeedFooter>>) {
  let tree!: TestRenderer.ReactTestRenderer;
  act(() => {
    tree = TestRenderer.create(<FeedFooter hasMore isLoadingMore={false} hasItems {...props} />);
  });
  return tree;
}

describe('FeedFooter after a failed page', () => {
  it('offers to load more again, with the rows kept', () => {
    const onRetryLoadMore = jest.fn();
    const tree = render({ loadFailed: true, onRetryLoadMore });
    const button = tree.root.findByType('Button' as never);
    expect(button.props.children).toBe('common.loadMore');
    act(() => button.props.onPress());
    expect(onRetryLoadMore).toHaveBeenCalledTimes(1);
  });

  it('shows nothing when idle with no failure', () => {
    expect(render({}).toJSON()).toBeNull();
  });

  it('shows nothing when the feed ended, even if a failure is flagged', () => {
    expect(
      render({ hasMore: false, loadFailed: true, onRetryLoadMore: jest.fn() }).toJSON(),
    ).toBeNull();
  });
});

/**
 * A feed that loads on request (a minor's account, oxy ADR 0068) offers its next
 * page instead of fetching it; and a home timeline read to its end says so.
 */
describe('FeedFooter on a feed that loads on request', () => {
  it('offers the next page, and loads it when asked', () => {
    const onRetryLoadMore = jest.fn();
    const tree = render({ loadOnRequest: true, onRetryLoadMore });
    const button = tree.root.findByType('Button' as never);
    expect(button.props.children).toBe('common.loadMore');
    act(() => button.props.onPress());
    expect(onRetryLoadMore).toHaveBeenCalledTimes(1);
  });

  it('offers nothing once there is no next page', () => {
    expect(
      render({ loadOnRequest: true, hasMore: false, onRetryLoadMore: jest.fn() }).toJSON(),
    ).toBeNull();
  });

  it('offers nothing before there are rows', () => {
    expect(
      render({ loadOnRequest: true, hasItems: false, onRetryLoadMore: jest.fn() }).toJSON(),
    ).toBeNull();
  });
});

describe('FeedFooter during public browse', () => {
  it('keeps account actions out of the feed between pages', () => {
    expect(render({ hasMore: true }).toJSON()).toBeNull();
  });

  it('shows only loading feedback while requesting the next page', () => {
    const tree = render({ isLoadingMore: true, loadOnRequest: true, onRetryLoadMore: jest.fn() });
    expect(tree.root.findByType('FeedSkeleton' as never).props.count).toBe(2);
    expect(tree.root.findAllByType('Button' as never)).toHaveLength(0);
  });

  it('shows nothing until the first page has rows', () => {
    expect(render({ hasItems: false, isLoadingMore: true }).toJSON()).toBeNull();
  });
});

describe('FeedFooter at the end of a home timeline', () => {
  const text = (tree: ReturnType<typeof render>) => JSON.stringify(tree.toJSON());

  it('says the reader is caught up', () => {
    expect(text(render({ hasMore: false, caughtUp: true }))).toContain('feed.caughtUp');
  });

  it('says nothing while there is more to load', () => {
    expect(render({ hasMore: true, caughtUp: true }).toJSON()).toBeNull();
  });

  it('says nothing unless the feed asks for it', () => {
    expect(render({ hasMore: false }).toJSON()).toBeNull();
  });
});
