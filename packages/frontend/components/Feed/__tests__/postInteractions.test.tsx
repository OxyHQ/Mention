import type React from 'react';
import TestRenderer, { act } from 'react-test-renderer';
import { PostVisibility } from '@mention/shared-types';
import type { HydratedPost } from '@mention/shared-types';

import {
  PostInteractionsProvider,
  usePostInteractions,
  type PostInteractions,
} from '../postInteractions';
import { PostInteractionsBinder } from '../PostInteractionsBinder';
import { toast } from '@oxy.so/bloom/toast';
import { presentSheet } from '@/utils/sheet';

/**
 * The feed row's one command controller (#1103). What it must keep from the
 * per-row hooks it replaced — optimistic writes through the store, attribution
 * on the positive action only, one write per tap — and what it must add: every
 * command acts on the post as the store holds it WHEN PRESSED, not on the copy
 * the row happened to render.
 */

const mockStore = {
  posts: new Map<string, HydratedPost>(),
  likePost: jest.fn(async () => undefined),
  unlikePost: jest.fn(async () => undefined),
  savePost: jest.fn(async () => undefined),
  unsavePost: jest.fn(async () => undefined),
  repostPost: jest.fn(async () => undefined),
  unrepostPost: jest.fn(async () => undefined),
  removePostEverywhere: jest.fn(),
  reinsertPost: jest.fn(),
  updatePostEverywhere: jest.fn(),
};

jest.mock('@/stores/postsStore', () => ({
  usePostsStore: {
    getState: () => ({
      ...mockStore,
      getPostFromDb: (id: string) => mockStore.posts.get(id) ?? null,
    }),
  },
}));

const mockShare = jest.fn();
jest.mock('@/hooks/usePostShare', () => ({ sharePost: (post: unknown) => mockShare(post) }));

jest.mock('expo-router', () => ({
  useRouter: () => ({ push: jest.fn(), back: jest.fn(), canGoBack: () => false }),
}));
const mockPrefetchQuery = jest.fn(() => Promise.resolve());
jest.mock('@tanstack/react-query', () => ({
  useQueryClient: () => ({
    invalidateQueries: jest.fn(),
    prefetchQuery: mockPrefetchQuery,
  }),
}));
jest.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, opts?: { defaultValue?: string }) => opts?.defaultValue ?? key,
  }),
}));
jest.mock('@oxy.so/bloom/theme', () => ({
  useTheme: () => ({ colors: { textSecondary: '#888', error: '#f00' } }),
}));
let mockAuth: Record<string, unknown> = { user: { id: 'viewer-1' } };
jest.mock('@oxy.so/services/ui/client', () => ({ useAuth: () => mockAuth }));
jest.mock('@oxy.so/bloom/toast', () => ({ toast: jest.fn() }));
jest.mock('@oxy.so/core', () => ({
  getNormalizedUserHandle: (u: { username?: string } | null) => u?.username ?? null,
}));
const mockPrefetchFeed = jest.fn();
jest.mock('@/hooks/useFeedQuery', () => ({
  prefetchFeed: (...args: unknown[]) => mockPrefetchFeed(...args),
}));
jest.mock('@/components/Profile/pinnedPostQuery', () => ({
  pinnedPostQueryOptions: (_viewerId: unknown, profileId: string) => ({ profileId }),
}));
jest.mock('@/utils/sheet', () => ({ presentSheet: jest.fn(() => Promise.resolve()) }));
const presentSheetMock = jest.mocked(presentSheet);
const mockNoteSheets = {
  canWrite: false,
  canRate: false,
  openAbout: jest.fn(),
  openWriteFlow: jest.fn(),
};
jest.mock('@/components/CommunityNotes/useCommunityNoteSheets', () => ({
  createCommunityNoteSheets: () => mockNoteSheets,
}));
const mockOpenInAllo = jest.fn();
jest.mock('@/hooks/useOpenInAllo', () => ({ useOpenInAllo: () => mockOpenInAllo }));
const mockOfferShare = jest.fn();
jest.mock('@/components/Stories/storyCreation', () => ({
  storyCreation: { offerShare: (...args: unknown[]) => mockOfferShare(...args) },
}));
let mockCanPost = true;
jest.mock('@/hooks/useCanPost', () => ({ useCanPost: () => mockCanPost }));

function post(id: string, viewerState: Partial<HydratedPost['viewerState']> = {}): HydratedPost {
  return {
    id,
    user: { id: `author-${id}`, username: 'author', name: { displayName: 'Author' } },
    authors: [],
    engagement: { likes: 0, reposts: 0, replies: 0 },
    content: { text: 'hi' },
    attachments: {},
    metadata: {
      visibility: PostVisibility.PUBLIC,
      createdAt: '2026-09-01T00:00:00.000Z',
      updatedAt: '2026-09-01T00:00:00.000Z',
    },
    viewerState: {
      isOwner: false,
      isCollaborator: false,
      isLiked: false,
      isReposted: false,
      isSaved: false,
      ...viewerState,
    },
    permissions: { canReply: true, canDelete: false, canPin: false, canViewSources: false },
  } as HydratedPost;
}

function Probe({ read }: { read: (commands: PostInteractions) => void }) {
  read(usePostInteractions());
  return null;
}

function capture(tree: (probe: React.ReactElement) => React.ReactElement): PostInteractions {
  let interactions: PostInteractions | undefined;
  act(() => {
    TestRenderer.create(
      tree(
        <Probe
          read={(value) => {
            interactions = value;
          }}
        />,
      ),
    );
  });
  if (!interactions) throw new Error('probe did not render');
  return interactions;
}

beforeAll(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
});

beforeEach(() => {
  jest.clearAllMocks();
  mockStore.posts.clear();
  mockCanPost = true;
  mockAuth = { user: { id: 'viewer-1' } };
});

describe('engagement commands', () => {
  const interactions = () => {
    mockAuth = { user: { id: 'viewer-1' }, isAuthenticated: true, canUsePrivateApi: true };
    return capture((probe) => (
      <PostInteractionsProvider>
        <PostInteractionsBinder />
        {probe}
      </PostInteractionsProvider>
    ));
  };

  it('likes with the feed as attribution, and unlikes without it', async () => {
    const commands = interactions();
    await commands.toggleLike(post('a'), 'for_you');
    expect(mockStore.likePost).toHaveBeenCalledWith({ postId: 'a', type: 'post' }, 'for_you');

    mockStore.posts.set('b', post('b', { isLiked: true }));
    await commands.toggleLike(post('b'), 'for_you');
    expect(mockStore.unlikePost).toHaveBeenCalledWith({ postId: 'b', type: 'post' });
  });

  it('acts on the store copy at press time, not the copy the row rendered', async () => {
    // The row rendered "not saved"; the store has since learned it IS saved
    // (another surface, a server echo). A captured flag would save it twice.
    mockStore.posts.set('p', post('p', { isSaved: true }));
    await interactions().toggleSave(post('p'), 'following');
    expect(mockStore.unsavePost).toHaveBeenCalledWith({ postId: 'p' });
    expect(mockStore.savePost).not.toHaveBeenCalled();
  });

  it('falls back to the row copy when the store has never seen the post', async () => {
    await interactions().toggleRepost(post('web-only', { isReposted: true }));
    expect(mockStore.unrepostPost).toHaveBeenCalledWith({ postId: 'web-only' });
  });

  it('ignores a second tap while the first write is in flight', async () => {
    let release!: () => void;
    mockStore.likePost.mockImplementationOnce(
      () =>
        new Promise<undefined>((resolve) => {
          release = () => resolve(undefined);
        }),
    );
    const commands = interactions();
    const first = commands.toggleLike(post('x'));
    await commands.toggleLike(post('x'));
    expect(mockStore.likePost).toHaveBeenCalledTimes(1);
    expect(mockStore.unlikePost).not.toHaveBeenCalled();
    release();
    await first;
    // …and the guard releases: the next tap goes through.
    await commands.toggleLike(post('x'));
    expect(mockStore.likePost).toHaveBeenCalledTimes(2);
  });

  it('shares the canonical copy', () => {
    const canonical = post('s');
    mockStore.posts.set('s', canonical);
    interactions().share(post('s'));
    expect(mockShare).toHaveBeenCalledWith(canonical);
  });
});

describe('session gate', () => {
  it.each([false, true])(
    'blocks optimistic writes while private API is unavailable (signed in: %s)',
    async (isAuthenticated) => {
      mockAuth = {
        user: isAuthenticated ? { id: 'viewer-1' } : null,
        isAuthenticated,
        canUsePrivateApi: false,
      };
      const commands = capture((probe) => (
        <PostInteractionsProvider>
          <PostInteractionsBinder />
          {probe}
        </PostInteractionsProvider>
      ));
      for (const action of ['toggleLike', 'toggleSave', 'toggleRepost'] as const)
        await commands[action](post('anonymous'));
      expect(commands.requireSession()).toBe(false);
      for (const action of ['likePost', 'savePost', 'repostPost'] as const)
        expect(mockStore[action]).not.toHaveBeenCalled();
      expect(toast).toHaveBeenCalledTimes(4);
      expect(toast).toHaveBeenLastCalledWith(
        isAuthenticated
          ? 'Your session is loading. Try again in a moment.'
          : 'Sign in to interact with posts.',
        { id: 'post-session-required', type: 'info' },
      );
      commands.share(post('anonymous'));
      expect(mockShare).toHaveBeenCalled();
    },
  );

  it('does not write before the session binder mounts', async () => {
    const commands = capture((probe) => (
      <PostInteractionsProvider>{probe}</PostInteractionsProvider>
    ));
    await commands.toggleLike(post('early'));
    expect(mockStore.likePost).not.toHaveBeenCalled();
  });
});

describe('bound sheet commands', () => {
  const bound = () =>
    capture((probe) => (
      <PostInteractionsProvider>
        <PostInteractionsBinder />
        {probe}
      </PostInteractionsProvider>
    ));

  beforeEach(() => {
    mockNoteSheets.canWrite = false;
    presentSheetMock.mockClear();
  });

  // The sheet's content is `<Suspense><Sheet onClose /></Suspense>`; closing it
  // is the sheet's own callback, so the test presses that and checks the
  // surface it was presented on is the one dismissed.
  const closeShownSheet = () => {
    const render = presentSheetMock.mock.calls.at(-1)?.[0];
    const surface = { dismiss: jest.fn(), present: jest.fn() };
    const shown = render?.(surface) as React.ReactElement<{
      children: React.ReactElement<{ onClose: () => void }>;
    }>;
    shown.props.children.props.onClose();
    return surface;
  };

  it('opens insights in a sheet, and closes it', () => {
    bound().openInsights('p1');
    expect(presentSheetMock).toHaveBeenCalledTimes(1);
    expect(closeShownSheet().dismiss).toHaveBeenCalled();
  });

  it('unbinds when the binder unmounts', () => {
    let interactions: PostInteractions | undefined;
    const tree = (withBinder: boolean) => (
      <PostInteractionsProvider>
        {withBinder ? <PostInteractionsBinder /> : null}
        <Probe
          read={(value) => {
            interactions = value;
          }}
        />
      </PostInteractionsProvider>
    );
    let renderer!: TestRenderer.ReactTestRenderer;
    act(() => {
      renderer = TestRenderer.create(tree(true));
    });
    act(() => renderer.update(tree(false)));
    interactions?.openInsights('p1');
    expect(presentSheetMock).not.toHaveBeenCalled();
  });

  it('without a binder, a sheet command is a logged no-op', () => {
    const commands = capture((probe) => (
      <PostInteractionsProvider>{probe}</PostInteractionsProvider>
    ));
    expect(() => commands.openInsights('p1')).not.toThrow();
    expect(presentSheetMock).not.toHaveBeenCalled();
  });

  it("hands the post's permalink to Allo's share picker", () => {
    bound().sendInAllo(post('p1'));
    expect(mockOfferShare).not.toHaveBeenCalled();
    const permalink = encodeURIComponent('https://mention.org/p/p1');
    expect(mockOpenInAllo).toHaveBeenCalledWith(
      { app: `allo://share?text=${permalink}`, web: `https://allo.you/share?text=${permalink}` },
      expect.stringContaining('Allo is not installed'),
    );
  });

  it.each([0, 2])('preserves clip index %i only for the current share', (index) => {
    const actions = bound();
    actions.sendInAllo(post('p1'), index);
    const permalink = encodeURIComponent(`https://mention.org/clips/p1/${index}`);
    expect(mockOpenInAllo).toHaveBeenLastCalledWith(
      { app: `allo://share?text=${permalink}`, web: `https://allo.you/share?text=${permalink}` },
      expect.any(String),
    );
    actions.sendInAllo(post('p1'));
    expect(mockOpenInAllo).toHaveBeenLastCalledWith(
      expect.objectContaining({
        web: 'https://allo.you/share?text=https%3A%2F%2Fmention.org%2Fp%2Fp1',
      }),
      expect.any(String),
    );
  });

  it('offers public posts in native Stories and keeps the Allo selection on the same clip', () => {
    mockAuth = { user: { id: 'viewer-1' }, canUsePrivateApi: true };
    const rendered = post('video');
    const latest = post('video');
    mockStore.posts.set('video', latest);
    bound().sendInAllo(rendered, 2);
    expect(mockOpenInAllo).not.toHaveBeenCalled();
    expect(mockOfferShare).toHaveBeenCalledWith('viewer-1', latest, expect.any(Function));
    mockOfferShare.mock.calls[0][2]();
    expect(mockOpenInAllo).toHaveBeenCalledWith(
      expect.objectContaining({
        web: 'https://allo.you/share?text=https%3A%2F%2Fmention.org%2Fclips%2Fvideo%2F2',
      }),
      expect.any(String),
    );
  });

  it('never offers a private or restricted post to a story, even when a row is stale', () => {
    mockAuth = { user: { id: 'viewer-1' }, canUsePrivateApi: true };
    const latest = post('p');
    latest.metadata.visibility = PostVisibility.FOLLOWERS_ONLY;
    mockStore.posts.set('p', latest);
    bound().sendInAllo(post('p'));
    mockCanPost = false;
    bound().sendInAllo(post('another'));
    expect(mockOpenInAllo).toHaveBeenCalledTimes(2);
    expect(mockOfferShare).not.toHaveBeenCalled();
  });

  it("routes a note's about sheet to the app's community-note flows", () => {
    const note = {
      id: 'n1',
      text: 'context',
      sourceUrls: [],
      status: 'shown',
      createdAt: '2026-09-01',
    } as never;
    bound().openCommunityNoteAbout(note);
    expect(mockNoteSheets.openAbout).toHaveBeenCalledWith(note);
  });
});

describe('profile prefetch', () => {
  it("starts the author's pinned post and posts feed once bound, and nothing before", () => {
    capture((probe) => (
      <PostInteractionsProvider>{probe}</PostInteractionsProvider>
    )).prefetchProfile('author-1');
    expect(mockPrefetchFeed).not.toHaveBeenCalled();

    const commands = capture((probe) => (
      <PostInteractionsProvider>
        <PostInteractionsBinder />
        {probe}
      </PostInteractionsProvider>
    ));
    commands.prefetchProfile(undefined);
    commands.prefetchProfile('author-1');

    expect(mockPrefetchQuery).toHaveBeenCalledTimes(1);
    expect(mockPrefetchQuery).toHaveBeenCalledWith({ profileId: 'author-1' });
    expect(mockPrefetchFeed).toHaveBeenCalledTimes(1);
    expect(mockPrefetchFeed.mock.calls[0][1]).toEqual({
      type: 'posts',
      userId: 'author-1',
      viewerId: undefined,
    });
  });

  it('reads as the signed-in viewer, and not at all while their session is still landing', () => {
    const bound = () =>
      capture((probe) => (
        <PostInteractionsProvider>
          <PostInteractionsBinder />
          {probe}
        </PostInteractionsProvider>
      ));
    mockAuth = { user: { id: 'viewer-1' }, isAuthenticated: true, canUsePrivateApi: false };
    bound().prefetchProfile('author-1');
    expect(mockPrefetchFeed).not.toHaveBeenCalled();

    mockAuth = { user: null, isAuthenticated: true, canUsePrivateApi: true };
    bound().prefetchProfile('author-1');
    expect(mockPrefetchQuery).not.toHaveBeenCalled();
    expect(mockPrefetchFeed).not.toHaveBeenCalled();

    mockAuth = { user: { id: 'viewer-1' }, isAuthenticated: true, canUsePrivateApi: true };
    bound().prefetchProfile('author-1');
    expect(mockPrefetchFeed.mock.calls[0][1]).toMatchObject({ viewerId: 'viewer-1' });
    mockAuth = { user: { id: 'viewer-1' } };
  });
});
