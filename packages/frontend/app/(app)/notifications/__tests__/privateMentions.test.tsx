import type React from 'react';
import TestRenderer, { act } from 'react-test-renderer';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { DataProvider, Store, withStore } from '@oxy.so/bloom-data';
import { User } from '@oxy.so/services/ui/client';
import type { PrivateMentionConversation } from '@mention/shared-types';

/**
 * The private-mentions inbox screen: each conversation becomes one Bloom
 * `ListItem` naming who it is with, previewing the newest post and opening
 * the thread root; an empty or failed read stays inside the list. The hook is
 * stubbed (it has its own test); the rows run for real.
 */

const mockPush = jest.fn();
const mockHook = {
  conversations: [] as PrivateMentionConversation[],
  isLoading: false,
  isError: false,
  isRefetching: false,
  hasNextPage: false,
  isFetchingNextPage: false,
  loadMore: jest.fn(),
  refetch: jest.fn(),
};

jest.mock('@/hooks/usePrivateMentionConversations', () => ({
  usePrivateMentionConversations: () => mockHook,
}));
jest.mock('@/lib/navigation/router', () => ({ useRouter: () => ({ push: mockPush }) }));
jest.mock('@oxy.so/services/ui/client', () => ({
  ...require('@/test-support/oxyUsers').oxyUsers,
  OxySignInButton: () => null,
  useAuth: () => ({
    user: { id: 'viewer' },
    isAuthResolved: true,
    isPrivateApiPending: false,
    canUsePrivateApi: true,
  }),
}));
jest.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (_key: string, options?: Record<string, unknown>) =>
      String(options?.defaultValue ?? _key).replace(/\{\{(\w+)\}\}/g, (_m, name: string) =>
        String(options?.[name] ?? ''),
      ),
  }),
}));
jest.mock('@oxy.so/bloom/screen', () => ({
  ...jest.requireActual('@oxy.so/bloom/screen'),
  Screen: ({ children }: { children: React.ReactNode }) => children,
}));
jest.mock('@oxy.so/bloom/page-header', () => ({
  ...jest.requireActual('@oxy.so/bloom/page-header'),
  PageHeader: () => null,
}));
jest.mock('@oxy.so/bloom/theme', () => ({
  ...jest.requireActual('@oxy.so/bloom/theme'),
  useTheme: () => ({ colors: { textSecondary: '#666' } }),
}));
jest.mock('@/components/SEO', () => ({ SEO: () => null }));
jest.mock('@/components/common/EmptyState.bloom', () => {
  // Mention's EmptyState is a .bloom view: a .bloom importer calls it, a TS one draws it. Either way
  // the stand-in is an element of its own type (`findByType(EmptyState)`) drawing the host `EmptyState`.
  const React = require('react');
  function EmptyState(props: Record<string, unknown>): unknown {
    return props.__drawn
      ? React.createElement('EmptyState', props)
      : React.createElement(EmptyState, { ...props, __drawn: true });
  }
  return { EmptyState };
});
jest.mock('@oxy.so/bloom/list', () => ({
  ...jest.requireActual('@oxy.so/bloom/list'),
  ListItem: 'ListItem',
  List: 'List',
  VirtualList: ({
    data,
    renderItem,
    keyExtractor,
    ListEmptyComponent,
  }: {
    data: unknown[];
    renderItem: (info: { item: unknown }) => React.ReactElement;
    keyExtractor: (item: unknown) => string;
    ListEmptyComponent: React.ReactElement;
  }) =>
    data.length === 0
      ? ListEmptyComponent
      : data.map((item) => <span key={keyExtractor(item)}>{renderItem({ item })}</span>),
}));

import PrivateMentionsScreen from '../private-mentions.bloom';

function conversation(
  rootId: string,
  participantIds: string[],
  author: { id: string; username: string; displayName?: string },
  text: string,
): PrivateMentionConversation {
  return {
    rootId,
    lastActivityAt: new Date().toISOString(),
    postCount: 1,
    participantIds,
    latestPost: {
      id: `${rootId}-latest`,
      user: { id: author.id, username: author.username, name: { displayName: author.displayName } },
      content: { text },
    } as unknown as PrivateMentionConversation['latestPost'],
  };
}

function render() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  // The account's `User` holds one participant: the row names them from it.
  const store = new Store();
  withStore(store, () =>
    User.put({ id: 'u2', username: 'luis', name: { displayName: 'Luis' } } as never),
  );
  let tree!: TestRenderer.ReactTestRenderer;
  act(() => {
    tree = TestRenderer.create(
      <DataProvider store={store}>
        <QueryClientProvider client={client}>
          <PrivateMentionsScreen />
        </QueryClientProvider>
      </DataProvider>,
    );
  });
  return tree;
}

describe('private mentions screen', () => {
  beforeEach(() => {
    mockPush.mockClear();
    mockHook.conversations = [];
    mockHook.isError = false;
    mockHook.isLoading = false;
  });

  it('names each conversation, previews its newest post and opens its thread', () => {
    mockHook.conversations = [
      conversation('root-1', ['u1'], { id: 'u1', username: 'ana', displayName: 'Ana' }, 'hi'),
      conversation('root-2', ['u1', 'u2', 'u3'], { id: 'viewer', username: 'me' }, 'plan'),
    ];
    const rows = render().root.findAllByType('ListItem' as unknown as React.ElementType);

    expect(rows.map((row) => row.props.conversation.name)).toEqual(['Ana', 'Luis and 2 more']);
    expect(rows[0].props.conversation.preview).toEqual({ text: 'hi', sender: undefined });
    expect(rows[1].props.conversation.preview).toEqual({ text: 'plan', sender: 'You' });

    act(() => rows[1].props.onPress());
    expect(mockPush).toHaveBeenCalledWith('/p/root-2');
  });

  it('names a pair, credits the other sender in a group, and falls back for media and unknowns', () => {
    const media = conversation('root-4', ['u9'], { id: 'u9', username: '' }, '');
    (media.latestPost.content as { media?: unknown[] }).media = [{ id: 'm1' }];
    mockHook.conversations = [
      conversation('root-3', ['u1', 'u2'], { id: 'u1', username: 'ana', displayName: 'Ana' }, 'yo'),
      media,
    ];
    const rows = render().root.findAllByType('ListItem' as unknown as React.ElementType);

    expect(rows[0].props.conversation.name).toBe('Ana and Luis');
    expect(rows[0].props.conversation.preview).toEqual({ text: 'yo', sender: 'Ana' });
    expect(rows[1].props.conversation.name).toBe('Private mentions');
    expect(rows[1].props.conversation.preview.attachment.label).toBe('Media');
  });

  it('previews a mention as the name the post body draws, never its markup', () => {
    // Private mentions always name someone, and the hydrated body stores each
    // one as `[@Label](target)`. The preview is plain text, so it gets the label.
    mockHook.conversations = [
      conversation(
        'root-5',
        ['u1'],
        { id: 'u1', username: 'ana', displayName: 'Ana' },
        '[@Nate](nate) and [@@alice@example.social](https://example.social/@alice) see this',
      ),
    ];
    const [row] = render().root.findAllByType('ListItem' as unknown as React.ElementType);

    expect(row.props.conversation.preview).toEqual({
      text: 'Nate and @alice@example.social see this',
      sender: undefined,
    });
    expect(row.props.label).toContain('Nate and @alice@example.social see this');
    expect(row.props.label).not.toContain('](');
  });

  it('keeps an empty or failed read inside the list', () => {
    const empty = render().root.findByType('EmptyState' as unknown as React.ElementType);
    expect(empty.props.title).toBe('No private mentions yet');

    mockHook.isError = true;
    const failed = render().root.findByType('EmptyState' as unknown as React.ElementType);
    expect(failed.props.error.title).toBe("Couldn't load private mentions");

    mockHook.isError = false;
    mockHook.isLoading = true;
    expect(render().root.findAllByType('List' as unknown as React.ElementType)).not.toHaveLength(0);
  });
});
