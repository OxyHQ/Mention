import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { Text } from 'react-native';
import { LessLikeThisSection } from '../../LessLikeThisSection';

/** The durable undo: what a reader asked to see less of, each with a way back. */

const mockList = jest.fn();
const mockTakeBack = jest.fn();
const mockToast = jest.fn();

jest.mock('@/services/lessLikeThisService', () => ({
  lessLikeThisService: {
    list: (cursor?: string) => mockList(cursor),
    takeBack: (...args: unknown[]) => mockTakeBack(...args),
  },
}));
let mockOffered = true;
jest.mock('@/hooks/useLessLikeThisAvailable', () => ({
  useLessLikeThisAvailable: (wanted: boolean) => wanted && mockOffered,
}));
jest.mock('@oxy.so/services/ui/client', () => ({
  useAuth: () => ({ canUsePrivateApi: true, user: { id: 'viewer' } }),
}));
jest.mock('@oxy.so/core', () => ({
  getNormalizedUserHandle: (user: { username?: string }) => user.username,
}));
jest.mock('@oxy.so/bloom/toast', () => ({ toast: (...args: unknown[]) => mockToast(...args) }));
jest.mock('@oxy.so/bloom/settings-modal', () => ({
  SettingsSection: ({ children }: { children: React.ReactNode }) => children,
}));
jest.mock('@oxy.so/bloom/grouped-section', () => ({
  GroupedSection: ({ children }: { children: React.ReactNode }) => children,
  GroupedSectionItem: ({
    title,
    description,
    rightElement,
  }: {
    title: string;
    description?: string;
    rightElement: React.ReactNode;
  }) => {
    const { View, Text: Label } = require('react-native');
    return (
      <View>
        <Label>{title}</Label>
        {description ? <Label>{description}</Label> : null}
        {rightElement}
      </View>
    );
  },
}));
jest.mock('@oxy.so/bloom/button', () => ({
  Button: ({
    onPress,
    accessibilityLabel,
  }: {
    onPress: () => void;
    accessibilityLabel: string;
  }) => {
    const { Pressable: Press } = require('react-native');
    return <Press accessibilityLabel={accessibilityLabel} onPress={onPress} />;
  },
}));
jest.mock('@/components/common/EmptyState.bloom', () => ({
  EmptyState: ({ title, error }: { title: string; error: { onRetry: () => void } }) => {
    const { Pressable: Press, Text: Label } = require('react-native');
    return (
      <Press accessibilityLabel="retry" onPress={error.onRetry}>
        <Label>{title}</Label>
      </Press>
    );
  },
}));
jest.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));

let tree: ReactTestRenderer;
let client: QueryClient;

const settle = async () => {
  for (let i = 0; i < 5; i += 1) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }
};
const render = async () => {
  client = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0 }, mutations: { gcTime: 0 } },
  });
  await act(async () => {
    tree = create(
      <QueryClientProvider client={client}>
        <LessLikeThisSection />
      </QueryClientProvider>,
    );
  });
  await settle();
};
const texts = () => tree.root.findAllByType(Text).map((node) => node.props.children);
const press = async (label: string) => {
  const target = tree.root.findAll(
    (node) => node.props.accessibilityLabel === label && typeof node.props.onPress === 'function',
  )[0];
  if (!target) throw new Error(`no control ${label}`);
  await act(async () => target.props.onPress());
  await settle();
};

const entry = (postId: string, name?: string) => ({
  postId,
  saidAt: '2026-11-30T00:00:00.000Z',
  post: name
    ? { id: postId, user: { username: name, name: { displayName: name } }, content: { text: 'hi' } }
    : undefined,
});

beforeEach(() => {
  jest.clearAllMocks();
  mockOffered = true;
});
afterEach(() => {
  act(() => tree.unmount());
  client.clear();
});

it('draws nothing for a reader who never said it', async () => {
  mockList.mockResolvedValue({ items: [] });
  await render();
  expect(tree.toJSON()).toBeNull();
});

it('lists each post, one that is gone included, and takes one back', async () => {
  mockList.mockResolvedValue({ items: [entry('p1', 'Ana'), entry('p2')] });
  mockTakeBack.mockResolvedValue(true);
  await render();
  expect(texts()).toEqual(['Ana', 'hi', 'feed.tuning.lessLikeThis.unavailable']);

  mockList.mockResolvedValue({ items: [entry('p2')] });
  await press('postActions.lessLikeThisUndo Ana');

  expect(mockTakeBack).toHaveBeenCalledWith('p1', 'viewer');
  expect(mockToast).toHaveBeenCalledWith('postActions.lessLikeThisUndone', { type: 'success' });
  expect(texts()).toEqual(['feed.tuning.lessLikeThis.unavailable']);
});

it('keeps a warned post covered: its warning stands in for its words', async () => {
  const warned = (postId: string, name: string, metadata: Record<string, unknown>) => ({
    ...entry(postId, name),
    post: { ...entry(postId, name).post, content: { text: `hidden ${name}` }, metadata },
  });
  mockList.mockResolvedValue({
    items: [
      warned('p1', 'Ana', { spoilerText: 'Spoilers' }),
      warned('p2', 'Bo', { isSensitive: true }),
    ],
  });
  await render();

  expect(texts()).toEqual(['Ana', 'Spoilers', 'Bo', 'post.sensitiveContent']);
});

it('keeps the entry when the undo is not kept', async () => {
  mockList.mockResolvedValue({ items: [entry('p1', 'Ana')] });
  mockTakeBack.mockResolvedValue(false);
  await render();
  await press('postActions.lessLikeThisUndo Ana');

  expect(mockToast).toHaveBeenCalledWith('postActions.lessLikeThisUndoFailed', { type: 'error' });
  expect(mockList).toHaveBeenCalledTimes(1);
});

it('reads further pages on request', async () => {
  mockList.mockImplementation(async (cursor?: string) =>
    cursor ? { items: [entry('p2', 'Bo')] } : { items: [entry('p1', 'Ana')], nextCursor: 'c1' },
  );
  await render();
  await press('common.loadMore');

  expect(mockList).toHaveBeenLastCalledWith('c1');
  expect(texts()).toContain('Bo');
});

it('says when it cannot be read, and reads again', async () => {
  mockList.mockRejectedValueOnce(new Error('offline')).mockResolvedValue({ items: [] });
  await render();
  expect(texts()).toEqual(['feed.tuning.lessLikeThis.loadFailed']);
  await press('retry');
  expect(tree.toJSON()).toBeNull();
});

it('draws no error where it is not offered', async () => {
  mockOffered = false;
  mockList.mockRejectedValue(new Error('403'));
  await render();
  expect(tree.toJSON()).toBeNull();
});
