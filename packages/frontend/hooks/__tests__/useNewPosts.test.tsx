import { AppState } from 'react-native';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import {
  NEW_POSTS_JITTER_MS,
  NEW_POSTS_MIN_INTERVAL_MS,
  NEW_POSTS_PROBE_LIMIT,
  useNewPosts,
} from '../useNewPosts';

const mockSubscribe = jest.fn();
const mockGetMtnFeed = jest.fn();
let mockVisible = true;
jest.mock('@oxy.so/bloom/screen', () => ({
  ...jest.requireActual('@oxy.so/bloom/screen'),
  useScreenVisible: () => mockVisible,
}));
jest.mock('@/services/socketService', () => ({
  socketService: { subscribeToFeedUpdates: (...args: unknown[]) => mockSubscribe(...args) },
}));
jest.mock('@/services/feedService', () => ({
  feedService: { getMtnFeed: (...args: unknown[]) => mockGetMtnFeed(...args) },
}));

const post = (id: string, minute: number) => ({
  id,
  metadata: { createdAt: new Date(Date.UTC(2026, 0, 1, 12, minute)).toISOString() },
});

type Result = ReturnType<typeof useNewPosts>;
type Props = Parameters<typeof useNewPosts>[0];

describe('useNewPosts', () => {
  let tree: ReactTestRenderer;
  let result: Result;
  let publish: () => void;
  let unsubscribe: jest.Mock;
  const loaded = [post('old', 1), post('older', 0)];
  const base: Props = { enabled: true, feedKey: 'viewer:following', items: loaded };

  function Probe(props: Props) {
    result = useNewPosts(props);
    return null;
  }
  const render = (props: Props = base) => {
    act(() => {
      if (tree) tree.update(<Probe {...props} />);
      else tree = create(<Probe {...props} />);
    });
  };
  const wait = async (ms = NEW_POSTS_MIN_INTERVAL_MS + NEW_POSTS_JITTER_MS) => {
    await act(async () => {
      await jest.advanceTimersByTimeAsync(ms);
    });
  };

  beforeEach(() => {
    jest.useFakeTimers();
    jest.clearAllMocks();
    mockVisible = true;
    unsubscribe = jest.fn();
    mockSubscribe.mockImplementation((_type, callback) => {
      publish = callback;
      return unsubscribe;
    });
    mockGetMtnFeed.mockResolvedValue({
      items: [post('new-2', 3), post('new-1', 2), post('old', 1)],
    });
  });
  afterEach(() => {
    act(() => tree?.unmount());
    tree = undefined as unknown as ReactTestRenderer;
    jest.useRealTimers();
  });

  it('counts the posts newer than the loaded head, after one rate-limited check', async () => {
    render();
    expect(mockSubscribe).toHaveBeenCalledWith('following', expect.any(Function));
    publish();
    publish();
    await wait(NEW_POSTS_MIN_INTERVAL_MS - 1);
    expect(mockGetMtnFeed).not.toHaveBeenCalled();
    await wait();
    expect(mockGetMtnFeed).toHaveBeenCalledTimes(1);
    expect(mockGetMtnFeed).toHaveBeenCalledWith(
      'following',
      expect.objectContaining({ limit: NEW_POSTS_PROBE_LIMIT }),
    );
    expect(result.count).toBe(2);
    expect(result.overflow).toBe(false);
  });

  it('shows the first three distinct authors still missing, in timeline order', async () => {
    const actor = (id: string, user: string) => ({
      ...post(id, 4),
      user: { id: user, name: { displayName: user }, avatar: `image-${user}` },
    });
    mockGetMtnFeed.mockResolvedValue({
      items: [
        actor('one', 'Sam'),
        actor('two', 'Jo'),
        actor('three', 'Sam'),
        actor('three', 'Sam'),
        actor('four', 'Val'),
        actor('five', 'Kim'),
      ],
    });
    render();
    publish();
    await wait();
    expect(result.count).toBe(5);
    expect(result.faces.map((a) => a.id)).toEqual(['Sam', 'Jo', 'Val']);
    expect(result.faces[0]).toMatchObject({ uri: 'image-Sam', displayName: 'Sam' });
    render({ ...base, items: [post('one', 4), post('three', 4), ...loaded] });
    expect(result.count).toBe(3);
    expect(result.faces.map((a) => a.id)).toEqual(['Jo', 'Val', 'Kim']);
    render({ ...base, feedKey: 'other:following' });
    expect(result.count).toBe(0);
    expect(result.faces).toEqual([]);
  });

  it('never revives a previous reader’s faces when the request finishes after a switch', async () => {
    let resolve!: (page: unknown) => void;
    mockGetMtnFeed.mockImplementationOnce(
      () =>
        new Promise((done) => {
          resolve = done;
        }),
    );
    render();
    publish();
    await wait();
    render({ ...base, feedKey: 'other:following' });
    expect(mockGetMtnFeed.mock.calls[0][1].signal.aborted).toBe(true);
    await act(async () => {
      resolve({ items: [{ ...post('private', 11), user: { id: 'previous' } }] });
    });
    expect(result.count).toBe(0);
    expect(result.faces).toEqual([]);
  });

  it('clears once the feed holds those posts, and on dismiss', async () => {
    render();
    publish();
    await wait();
    render({ ...base, items: [post('new-1', 2), ...loaded] });
    expect(result.count).toBe(1);
    act(() => result.dismiss());
    expect(result.count).toBe(0);
  });

  it('reports a full page of unseen posts as overflow', async () => {
    mockGetMtnFeed.mockResolvedValue({
      items: Array.from({ length: NEW_POSTS_PROBE_LIMIT }, (_, i) => post(`n${i}`, 10 + i)),
    });
    render();
    publish();
    await wait();
    expect(result.overflow).toBe(true);
    render({ ...base, items: [post('n0', 10), ...loaded] });
    expect(result.count).toBe(NEW_POSTS_PROBE_LIMIT - 1);
    expect(result.overflow).toBe(true);
  });

  it('stays quiet while the screen is hidden and checks on return', async () => {
    render();
    mockVisible = false;
    render();
    expect(unsubscribe).toHaveBeenCalledTimes(1);
    await wait();
    expect(mockGetMtnFeed).not.toHaveBeenCalled();
    mockVisible = true;
    render();
    await wait(NEW_POSTS_JITTER_MS);
    expect(mockGetMtnFeed).toHaveBeenCalledTimes(1);
  });

  it('skips a scheduled read in the background and coalesces checks on foreground', async () => {
    const listener = jest.mocked(AppState.addEventListener);
    const initial = AppState.currentState;
    try {
      render();
      const change = listener.mock.calls.find(([event]) => event === 'change')?.[1];
      if (typeof change !== 'function') throw Error('Missing AppState listener');
      change('inactive');
      change('active');
      publish();
      AppState.currentState = 'background';
      await wait();
      expect(mockGetMtnFeed).not.toHaveBeenCalled();
      AppState.currentState = 'active';
      change('active');
      change('active');
      await wait();
      expect(mockGetMtnFeed).toHaveBeenCalledTimes(1);
      expect(result.count).toBe(2);
      mockGetMtnFeed.mockResolvedValueOnce({});
      change('active');
      await wait();
      expect(mockGetMtnFeed).toHaveBeenCalledTimes(2);
      expect(result.count).toBe(0);
    } finally {
      AppState.currentState = initial;
    }
  });

  it('ignores an undated row when comparing the head of the timeline', async () => {
    render({ ...base, items: [{ id: 'no-date' }, ...loaded] });
    publish();
    await wait();
    expect(result.count).toBe(2);
  });

  it('does nothing when disabled or before the feed has loaded', async () => {
    render({ ...base, enabled: false });
    expect(mockSubscribe).not.toHaveBeenCalled();
    render({ ...base, items: [] });
    publish();
    await wait();
    expect(mockGetMtnFeed).not.toHaveBeenCalled();
  });

  it('keeps the page as it is when a check fails', async () => {
    mockGetMtnFeed.mockRejectedValue(new Error('offline'));
    render();
    publish();
    await wait();
    expect(result.count).toBe(0);
  });
});
