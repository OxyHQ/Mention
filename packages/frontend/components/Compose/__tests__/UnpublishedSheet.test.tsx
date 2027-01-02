import type React from 'react';
import { useDialogHeader } from '@oxy.so/bloom/dialog';
import { Text } from 'react-native';
import TestRenderer, { act } from 'react-test-renderer';
import UnpublishedSheet from '../UnpublishedSheet';

/**
 * The reported bug was discoverability, not plumbing: the scheduled-posts
 * endpoint had been live and routed for a long time with no way to reach it, and
 * users went looking in the drafts sheet. So the thing worth guarding is that
 * BOTH tabs exist on that one sheet and that picking one swaps the panel — a
 * regression here would restore the original complaint even with the hook and
 * the list still perfectly correct.
 */

const mockRouterPush = jest.fn();
const mockToast = jest.fn();

const mockScheduled: {
  scheduledPosts: { id: string }[];
  isLoading: boolean;
  isError: boolean;
  refetch: jest.Mock;
  cancelScheduledPost: jest.Mock;
} = {
  scheduledPosts: [],
  isLoading: false,
  isError: false,
  refetch: jest.fn(),
  cancelScheduledPost: jest.fn(),
};

const mockServerDrafts: {
  serverDrafts: { id: string }[];
  isLoading: boolean;
  isError: boolean;
  refetch: jest.Mock;
  publishServerDraft: jest.Mock;
  deleteServerDraft: jest.Mock;
} = {
  serverDrafts: [],
  isLoading: false,
  isError: false,
  refetch: jest.fn(),
  publishServerDraft: jest.fn(),
  deleteServerDraft: jest.fn(),
};

jest.mock('expo-router', () => ({ useRouter: () => ({ push: mockRouterPush }) }));

jest.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, options?: { defaultValue?: string }) => options?.defaultValue ?? key,
    i18n: { language: 'en-US' },
  }),
}));

jest.mock('@oxy.so/bloom/theme', () => ({
  useTheme: () => ({
    colors: {
      border: '#333',
      card: '#fff',
      primary: '#7c3aed',
      text: '#000',
      textSecondary: '#666',
      textTertiary: '#999',
    },
  }),
}));

jest.mock('@oxy.so/bloom/dialog', () => ({ useDialogHeader: jest.fn() }));
jest.mock('@oxy.so/bloom/button', () => {
  const { TouchableOpacity } = jest.requireActual('react-native');
  return {
    Button: ({
      children,
      accessibilityLabel,
      onPress,
    }: {
      children: string;
      accessibilityLabel?: string;
      onPress: () => void;
    }) => (
      <TouchableOpacity
        accessibilityRole="button"
        accessibilityLabel={accessibilityLabel ?? children}
        onPress={onPress}
      />
    ),
  };
});
jest.mock('@oxy.so/bloom/toast', () => ({ toast: (...args: unknown[]) => mockToast(...args) }));

jest.mock('@oxy.so/services/ui/client', () => ({ useAuth: () => ({ user: { id: 'author' } }) }));
jest.mock('@oxy.so/core', () => ({ getNormalizedUserHandle: () => 'author' }));
jest.mock('@/hooks/usePrivateMediaUrls', () => ({ usePrivateMediaUrls: () => jest.fn() }));
jest.mock('@/utils/draftPreview', () => ({
  draftToPreviewPost: ({ draft }: { draft: { id: string } }) => ({
    post: draft,
    remainingThreadItems: 0,
  }),
}));
jest.mock('@/utils/alerts', () => ({ confirmDialog: jest.fn() }));
jest.mock('../serverDraftActions', () => ({ otherDraftLanguages: () => [] }));
jest.mock('@/components/Feed/PostItem', () => {
  const { Text: RNText } = jest.requireActual('react-native');
  return {
    __esModule: true,
    default: ({ post }: { post: { id: string } }) => <RNText>{`PREVIEW ${post.id}`}</RNText>,
  };
});

jest.mock('@/hooks/useScheduledPosts', () => ({
  useScheduledPosts: () => mockScheduled,
}));

jest.mock('@/hooks/useServerDrafts', () => ({
  useServerDrafts: () => mockServerDrafts,
}));

jest.mock('../DraftsList', () => {
  const react = jest.requireActual('react');
  const { Text: RNText, TouchableOpacity, View } = jest.requireActual('react-native');
  return {
    __esModule: true,
    // The real list reads its rows from `useDraftsList`; here it only has to
    // hand the sheet a device draft and an account draft to act on.
    default: (props: {
      onPreviewDraft: (draft: { id: string; mediaIds: [] }) => void;
      onLoadDraft: (draft: { id: string }) => void;
      onPreviewServerDraft: (post: { id: string }) => void;
      onEditServerDraft: (post: { id: string }) => void;
    }) =>
      react.createElement(
        View,
        null,
        react.createElement(RNText, null, 'DRAFTS PANEL'),
        react.createElement(TouchableOpacity, {
          key: 'load',
          accessibilityRole: 'button',
          accessibilityLabel: 'draft-load',
          onPress: () => props.onLoadDraft({ id: 'draft-1' }),
        }),
        react.createElement(TouchableOpacity, {
          key: 'server-preview',
          accessibilityRole: 'button',
          accessibilityLabel: 'server-draft-row',
          onPress: () => props.onPreviewServerDraft({ id: 'server-draft-1' }),
        }),
        react.createElement(TouchableOpacity, {
          key: 'server-edit',
          accessibilityRole: 'button',
          accessibilityLabel: 'server-draft-edit',
          onPress: () => props.onEditServerDraft({ id: 'server-draft-1' }),
        }),
        react.createElement(TouchableOpacity, {
          key: 'preview',
          accessibilityRole: 'button',
          accessibilityLabel: 'draft-row',
          onPress: () => props.onPreviewDraft({ id: 'draft-1', mediaIds: [] }),
        }),
      ),
  };
});

jest.mock('../ScheduledPostsList', () => {
  const react = jest.requireActual('react');
  const { Text: RNText, TouchableOpacity, View } = jest.requireActual('react-native');
  return {
    __esModule: true,
    default: (props: {
      posts: { id: string }[];
      onPreview: (post: unknown) => void;
      onEdit: (post: unknown) => void;
    }) =>
      react.createElement(
        View,
        null,
        react.createElement(
          TouchableOpacity,
          {
            key: 'row',
            accessibilityRole: 'button',
            accessibilityLabel: 'row',
            onPress: () => props.onPreview(props.posts[0]),
          },
          react.createElement(RNText, null, 'SCHEDULED PANEL'),
        ),
        react.createElement(TouchableOpacity, {
          key: 'edit',
          accessibilityRole: 'button',
          accessibilityLabel: 'edit-row',
          onPress: () => props.onEdit(props.posts[0]),
        }),
      ),
  };
});

function backFromPreview(title: string) {
  const header = jest.mocked(useDialogHeader).mock.lastCall?.[0];
  expect(header).toMatchObject({ title, onBack: expect.any(Function), showClose: false });
  act(() => header?.onBack?.());
}

function renderSheet(overrides: Partial<React.ComponentProps<typeof UnpublishedSheet>> = {}) {
  let tree: TestRenderer.ReactTestRenderer | undefined;
  act(() => {
    tree = TestRenderer.create(
      <UnpublishedSheet
        onClose={() => {}}
        onLoadDraft={() => {}}
        currentDraftId={null}
        {...overrides}
      />,
    );
  });
  if (!tree) throw new Error('UnpublishedSheet failed to render');
  return tree;
}

function textContent(tree: TestRenderer.ReactTestRenderer): string {
  return (
    tree.root
      .findAllByType(Text)
      .flatMap((node) => node.props.children)
      // The tab badge renders its count as a NUMBER child, so a string-only
      // filter here would silently drop the very thing one case asserts.
      .filter(
        (child): child is string | number => typeof child === 'string' || typeof child === 'number',
      )
      .map(String)
      .join(' | ')
  );
}

function press(tree: TestRenderer.ReactTestRenderer, label: string) {
  const button = tree.root.find(
    (node) => node.props.accessibilityRole === 'button' && node.props.accessibilityLabel === label,
  );
  act(() => {
    button.props.onPress();
  });
}

function pressTab(tree: TestRenderer.ReactTestRenderer, label: string) {
  const tab = tree.root
    .findAll((node) => node.props.accessibilityRole === 'tab')
    .find((node) => node.findAllByType(Text).some((child) => child.props.children === label));
  if (!tab) throw new Error(`No tab labelled "${label}"`);
  act(() => {
    tab.props.onPress();
  });
}

describe('UnpublishedSheet', () => {
  beforeAll(() => {
    (
      globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }
    ).IS_REACT_ACT_ENVIRONMENT = true;
  });

  beforeEach(() => {
    jest.clearAllMocks();
    mockScheduled.scheduledPosts = [];
    mockServerDrafts.serverDrafts = [];
  });

  it('announces saving, ignores repeated selection, and restores interaction after cancellation', async () => {
    let finish!: () => void;
    const promise = new Promise<void>((resolve) => {
      finish = resolve;
    });
    const onLoadDraft = jest.fn(() => promise);
    const tree = renderSheet({ onLoadDraft });
    press(tree, 'draft-load');
    press(tree, 'draft-load');
    expect(onLoadDraft).toHaveBeenCalledTimes(1);
    expect(textContent(tree)).toContain('common.saving');
    expect(
      tree.root.findAll((node) => node.props.accessibilityRole === 'alert').length,
    ).toBeGreaterThan(0);
    await act(async () => {
      finish();
      await promise;
    });
    expect(textContent(tree)).not.toContain('common.saving');
    press(tree, 'draft-load');
    expect(onLoadDraft).toHaveBeenCalledTimes(2);
    await act(async () => {
      await promise;
    });
    act(() => tree.unmount());
  });

  it('can be closed and reopened while an earlier selection is pending', async () => {
    let finish!: () => void;
    const pending = new Promise<void>((resolve) => {
      finish = resolve;
    });
    const first = jest.fn(() => pending);
    const oldTree = renderSheet({ onLoadDraft: first });
    press(oldTree, 'draft-load');
    act(() => oldTree.unmount());
    const second = jest.fn();
    const newTree = renderSheet({ onLoadDraft: second });
    press(newTree, 'draft-load');
    expect(second).toHaveBeenCalledTimes(1);
    await act(async () => {
      finish();
      await pending;
    });
    act(() => newTree.unmount());
  });

  it('reports an unexpected selection failure and restores interaction', async () => {
    const onLoadDraft = jest.fn(async () => {
      throw new Error('unexpected');
    });
    const tree = renderSheet({ onLoadDraft });
    press(tree, 'draft-load');
    await act(async () => {
      await Promise.resolve();
    });
    expect(mockToast).toHaveBeenCalledWith("We couldn't load the drafts saved on this device", {
      type: 'error',
    });
    expect(textContent(tree)).not.toContain('common.saving');
    act(() => tree.unmount());
  });

  it('offers a Scheduled tab beside Drafts, opening on Drafts', () => {
    const tree = renderSheet();
    const rendered = textContent(tree);

    expect(rendered).toContain('compose.drafts');
    expect(rendered).toContain('Scheduled');
    expect(rendered).toContain('DRAFTS PANEL');
    expect(rendered).not.toContain('SCHEDULED PANEL');

    act(() => tree.unmount());
  });

  it('swaps to the scheduled queue when that tab is picked', () => {
    const tree = renderSheet();

    pressTab(tree, 'Scheduled');

    const rendered = textContent(tree);
    expect(rendered).toContain('SCHEDULED PANEL');
    expect(rendered).not.toContain('DRAFTS PANEL');

    act(() => tree.unmount());
  });

  it('opens the preview for the tapped post, and comes back to the list', () => {
    mockScheduled.scheduledPosts = [{ id: 'post-soon' }];
    const tree = renderSheet();

    pressTab(tree, 'Scheduled');
    press(tree, 'row');
    expect(textContent(tree)).toContain('PREVIEW post-soon');
    // The list is REPLACED, not stacked behind a second sheet.
    expect(textContent(tree)).not.toContain('SCHEDULED PANEL');

    backFromPreview('Preview');
    expect(textContent(tree)).toContain('SCHEDULED PANEL');

    act(() => tree.unmount());
  });

  it('takes the preview down when the previewed post leaves the queue', () => {
    mockScheduled.scheduledPosts = [{ id: 'post-soon' }];
    const tree = renderSheet();

    pressTab(tree, 'Scheduled');
    press(tree, 'row');
    expect(textContent(tree)).toContain('PREVIEW post-soon');

    // A cancel (or a refetch that no longer has it) drops the post. Holding the
    // preview by VALUE would keep rendering a post the server no longer has.
    mockScheduled.scheduledPosts = [];
    act(() => {
      tree.update(
        <UnpublishedSheet onClose={() => {}} onLoadDraft={() => {}} currentDraftId={null} />,
      );
    });

    expect(textContent(tree)).not.toContain('PREVIEW post-soon');
    expect(textContent(tree)).toContain('SCHEDULED PANEL');

    act(() => tree.unmount());
  });

  it("opens the composer on the post's OWN edit route, and closes the sheet", () => {
    mockScheduled.scheduledPosts = [{ id: 'post-soon' }];
    const onClose = jest.fn();
    const tree = renderSheet({ onClose });

    pressTab(tree, 'Scheduled');
    press(tree, 'edit-row');

    // `/compose?editPostId=` — the composer's SERVER-post edit route, which
    // loads through `edit-source` and saves through `PUT /posts/:id`. Routing it
    // at the local-draft loader instead would create a second post and strand
    // the scheduled one.
    expect(mockRouterPush).toHaveBeenCalledWith('/compose?editPostId=post-soon');
    expect(onClose).toHaveBeenCalledTimes(1);

    act(() => tree.unmount());
  });

  it('edits from inside the preview too, on the same route', () => {
    mockScheduled.scheduledPosts = [{ id: 'post-soon' }];
    const tree = renderSheet();

    pressTab(tree, 'Scheduled');
    press(tree, 'row');
    press(tree, 'Edit scheduled post');

    expect(mockRouterPush).toHaveBeenCalledWith('/compose?editPostId=post-soon');

    act(() => tree.unmount());
  });

  it('badges the tab with how many posts are waiting', () => {
    mockScheduled.scheduledPosts = [{ id: 'a' }, { id: 'b' }, { id: 'c' }];
    const tree = renderSheet();

    expect(textContent(tree)).toContain('3');

    act(() => tree.unmount());
  });

  it('previews a DRAFT from the drafts tab, and comes back to the list', () => {
    const tree = renderSheet();

    press(tree, 'draft-row');
    expect(textContent(tree)).toContain('PREVIEW draft-1');
    // Replaced, not stacked — the same shape the scheduled preview uses.
    expect(textContent(tree)).not.toContain('DRAFTS PANEL');

    backFromPreview('Draft preview');
    expect(textContent(tree)).toContain('DRAFTS PANEL');

    act(() => tree.unmount());
  });

  it('loads the previewed draft into the composer, leaving the preview first', () => {
    const onLoadDraft = jest.fn();
    const tree = renderSheet({ onLoadDraft });

    press(tree, 'draft-row');
    press(tree, 'Continue writing');

    expect(onLoadDraft).toHaveBeenCalledTimes(1);
    expect(onLoadDraft.mock.calls[0][0].id).toBe('draft-1');
    // Leaving the preview matters: the composer is behind this sheet, so staying
    // would leave the user looking at a preview of what they are now editing.
    expect(textContent(tree)).not.toContain('PREVIEW draft-1');

    act(() => tree.unmount());
  });

  it('previews a server draft in place of the list, and comes back to it', () => {
    mockServerDrafts.serverDrafts = [{ id: 'server-draft-1' }];
    const tree = renderSheet();

    press(tree, 'server-draft-row');
    expect(textContent(tree)).toContain('PREVIEW server-draft-1');
    expect(textContent(tree)).not.toContain('DRAFTS PANEL');

    backFromPreview('Draft preview');
    expect(textContent(tree)).toContain('DRAFTS PANEL');

    act(() => tree.unmount());
  });

  it('takes the preview down when the draft leaves the account (published or deleted)', () => {
    mockServerDrafts.serverDrafts = [{ id: 'server-draft-1' }];
    const tree = renderSheet();

    press(tree, 'server-draft-row');
    mockServerDrafts.serverDrafts = [];
    act(() => {
      tree.update(
        <UnpublishedSheet onClose={() => {}} onLoadDraft={() => {}} currentDraftId={null} />,
      );
    });

    expect(textContent(tree)).not.toContain('PREVIEW server-draft-1');
    expect(textContent(tree)).toContain('DRAFTS PANEL');

    act(() => tree.unmount());
  });

  it("edits a server draft on the composer's server-post edit route, from the row and the preview", () => {
    mockServerDrafts.serverDrafts = [{ id: 'server-draft-1' }];
    const onClose = jest.fn();
    const tree = renderSheet({ onClose });

    // A server draft is a server post: loading it into the LOCAL draft loader
    // would publish a second post and leave the draft behind.
    press(tree, 'server-draft-edit');
    expect(mockRouterPush).toHaveBeenLastCalledWith('/compose?editPostId=server-draft-1');
    expect(onClose).toHaveBeenCalledTimes(1);

    press(tree, 'server-draft-row');
    press(tree, 'Edit draft');
    expect(mockRouterPush).toHaveBeenCalledTimes(2);
    expect(mockRouterPush).toHaveBeenLastCalledWith('/compose?editPostId=server-draft-1');

    act(() => tree.unmount());
  });
});
