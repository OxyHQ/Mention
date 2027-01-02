import { Text } from 'react-native';
import TestRenderer, { act } from 'react-test-renderer';
import { PostVisibility } from '@mention/shared-types';
import type { HydratedPost } from '@mention/shared-types';

import { signInAs, signOutForTests } from '@/test-support/accountScope';
import { replyHighlight, type ReplyHighlight } from '../replyThread';
import { PostMenuContent } from '../PostMenuContent';

/**
 * The rows of a post's ⋯ menu: which are offered to whom. The menu is built
 * when the content mounts (the header mounts it on open), against the post as
 * the store holds it then.
 */

const mockPosts = new Map<string, HydratedPost>();
jest.mock('@/stores/postsStore', () => ({
  usePostsStore: {
    getState: () => ({
      getPostFromDb: (id: string) => mockPosts.get(id) ?? null,
      removePostEverywhere: jest.fn(),
      reinsertPost: jest.fn(),
      updatePostEverywhere: jest.fn(),
    }),
  },
}));
jest.mock('expo-router', () => ({
  useRouter: () => ({ push: jest.fn(), back: jest.fn(), canGoBack: () => false }),
}));
jest.mock('@tanstack/react-query', () => ({
  ...jest.requireActual('@tanstack/react-query'),
  useQueryClient: () => ({}),
  useQuery: () => ({ isSuccess: true, data: true }),
}));
jest.mock('react-i18next', () => ({
  useTranslation: () => ({
    t: (key: string, opts?: { defaultValue?: string }) => opts?.defaultValue ?? key,
  }),
}));
jest.mock('@oxy.so/bloom/theme', () => ({
  useTheme: () => ({ colors: { textSecondary: '#888', error: '#f00' } }),
}));
let mockAuth: Record<string, unknown> = {};
jest.mock('@oxy.so/services/ui/client', () => ({ useAuth: () => mockAuth }));
jest.mock('@oxy.so/bloom/toast', () => ({ toast: jest.fn() }));
jest.mock('@oxy.so/core', () => ({
  getNormalizedUserHandle: (u: { username?: string } | null) => u?.username ?? null,
}));
jest.mock('@/services/feedService', () => ({ feedService: {} }));
jest.mock('@/services/muteService', () => ({ muteService: {} }));
jest.mock('@/services/lanesService', () => ({ lanesService: {} }));
jest.mock('@/services/reportService', () => ({ reportService: {} }));
jest.mock('@/services/communityService', () => ({ communityService: {} }));
jest.mock('@/stores/laneInvalidation', () => ({ noteLaneListsChanged: jest.fn() }));
jest.mock('@/utils/api', () => ({ authenticatedClient: { post: jest.fn(), delete: jest.fn() } }));
jest.mock('@/utils/alerts', () => ({ confirmDialog: jest.fn() }));
jest.mock('expo-clipboard', () => ({ setStringAsync: jest.fn() }));
jest.mock('@/hooks/useCommunitiesPreview', () => ({ useCommunitiesPreview: () => true }));
let mockOperates = false;
const mockUseOperatesAccount = jest.fn((_params: unknown) => mockOperates);
jest.mock('@/components/Profile/hooks/useOperatesAccount', () => ({
  useOperatesAccount: (params: unknown) => mockUseOperatesAccount(params),
}));
const mockOpenBoostInfo = jest.fn();
jest.mock('@/components/Post/Boost/PostBoostInfo', () => ({
  openPostBoostInfo: (...args: unknown[]) => mockOpenBoostInfo(...args),
}));
const mockNoteSheets = {
  canWrite: false,
  canRate: false,
  openAbout: jest.fn(),
  openWriteFlow: jest.fn(),
};
const mockOpenTipSheet = jest.fn();
let mockAuthorHasWallet: boolean | undefined = true;
const mockUseTipEligibility = jest.fn((_id: string | undefined, _enabled?: boolean) => ({
  data: mockAuthorHasWallet,
}));
jest.mock('@/hooks/useTipEligibility', () => ({
  useTipEligibility: (id: string | undefined, enabled?: boolean) =>
    mockUseTipEligibility(id, enabled),
}));
jest.mock('@/components/Tips/openTipSheet', () => ({
  openTipSheet: (...args: unknown[]) => mockOpenTipSheet(...args),
}));
jest.mock('@/components/CommunityNotes/useCommunityNoteSheets', () => ({
  createCommunityNoteSheets: () => mockNoteSheets,
}));

function post(id: string, viewerState: Partial<HydratedPost['viewerState']> = {}): HydratedPost {
  return {
    id,
    user: { id: `author-${id}`, username: 'author', name: { displayName: 'Author' } },
    authors: [],
    content: { text: 'hi' },
    attachments: {},
    metadata: {
      visibility: PostVisibility.PUBLIC,
      createdAt: '2026-09-01T00:00:00.000Z',
      updatedAt: '2026-09-01T00:00:00.000Z',
    },
    engagement: { likes: 0, reposts: 0, replies: 0 },
    viewerState: { isOwner: false, isSaved: false, ...viewerState },
    permissions: { canReply: true, canDelete: false, canPin: false, canViewSources: false },
  } as HydratedPost;
}

function rows(
  viewPost: HydratedPost,
  reply?: ReplyHighlight,
  source?: string,
  isPostDetail = false,
) {
  let renderer!: TestRenderer.ReactTestRenderer;
  act(() => {
    renderer = TestRenderer.create(
      <PostMenuContent
        post={viewPost}
        reply={reply}
        source={source}
        isPostDetail={isPostDetail}
        onOpenArticle={jest.fn()}
        onInsights={jest.fn()}
      />,
    );
  });
  return renderer.root
    .findAll((node) => node.type === Text && node.props.accessibilityRole === 'menuitem')
    .map((node) => ({ label: String(node.props.children), onPress: node.props.onPress }));
}

const labels = (viewPost: HydratedPost) => rows(viewPost).map((row) => row.label);

beforeAll(() => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
});

beforeEach(() => {
  jest.clearAllMocks();
  mockPosts.clear();
  mockOperates = false;
  mockNoteSheets.canWrite = false;
  mockAuth = { user: { id: 'viewer-1' }, isAuthenticated: true, canUsePrivateApi: true };
});

describe('PostMenuContent', () => {
  it('offers feedback only on recommended posts of other people and never on the post detail', () => {
    signInAs('viewer-1');
    try {
      function offered(source: string, own = false, detail = false) {
        const item = post('recommended', { isOwner: own });
        return rows(item, undefined, source, detail).some(
          (row) => row.label === 'postActions.lessLikeThis',
        );
      }
      expect(offered('for_you')).toBe(true);
      expect(offered('following')).toBe(false);
      expect(offered('for_you', true)).toBe(false);
      expect(offered('explore', false, true)).toBe(false);
    } finally {
      signOutForTests();
    }
  });

  it.each([false, true])(
    'offers Post info on a boosted post, signed in or not (signed in: %s)',
    (signedIn) => {
      if (!signedIn) mockAuth = { user: null, canUsePrivateApi: false };
      expect(labels(post('plain'))).not.toContain('promotion.postInfo');
      const paidPromotion = { adId: 'ad-1', isDonation: false };
      const info = rows({ ...post('boosted'), paidPromotion }).find(
        (row) => row.label === 'promotion.postInfo',
      );
      act(() => info?.onPress());
      expect(mockOpenBoostInfo).toHaveBeenCalledWith(paidPromotion);
    },
  );

  it('offers highlights to the manager of the parent, independent of reply ownership', () => {
    signInAs('viewer-1');
    try {
      const reply = { ...post('child'), parentPostId: 'root', pinned: true };
      const owner = replyHighlight(post('root', { isOwner: true }), reply);
      const labels = rows(reply, owner).map((row) => row.label);
      expect(labels).toEqual(
        expect.arrayContaining(['watch.replies.unpin', 'watch.replies.heart']),
      );
      const ownReply = { ...reply, viewerState: { ...reply.viewerState, isOwner: true } };
      const other = replyHighlight(post('root'), ownReply);
      expect(rows(ownReply, other).some((row) => row.label.startsWith('watch.replies.'))).toBe(
        false,
      );
    } finally {
      signOutForTests();
    }
  });

  it.each([false, true])(
    'honors the server insight permission over ownership (allowed: %s)',
    (allowed) => {
      const item = post('insights-permission', { isOwner: !allowed });
      item.permissions = { ...item.permissions, canViewInsights: allowed };
      expect(labels(item).includes('postActions.insights')).toBe(allowed);
    },
  );

  it.each([false, true])('offers saving only with a ready session (ready: %s)', (ready) => {
    mockAuth = { user: ready ? { id: 'viewer-1' } : null, canUsePrivateApi: ready };
    expect(labels(post('menu-save')).includes('postActions.save')).toBe(ready);
  });

  it('is built from the canonical post in the store, not the copy the row rendered', () => {
    // The row rendered a stranger's post; the store says the viewer owns it.
    mockPosts.set('owned', post('owned', { isOwner: true }));
    const shown = labels(post('owned'));
    expect(shown).toContain('postActions.delete');
    expect(shown).not.toContain('postActions.reportPost');
  });

  it("offers a community's moderation only to its moderators", () => {
    const inCommunity = {
      ...post('in-forum'),
      community: { id: 'forum-1', username: 'forum', kind: 'community', isFederated: false },
    } as HydratedPost;

    mockOperates = true;
    expect(labels(inCommunity)).toContain('Remove from !{{community}}');
    expect(mockUseOperatesAccount).toHaveBeenCalledWith({
      accountId: 'forum-1',
      accountKind: 'community',
    });

    mockOperates = false;
    expect(labels(inCommunity)).not.toContain('Remove from !{{community}}');
  });

  it('offers "Add community note" to a non-owner only when a writer is configured', () => {
    mockNoteSheets.canWrite = true;
    const add = rows(post('n')).find((row) => row.label === 'Add community note');
    expect(add).toBeDefined();
    add?.onPress();
    expect(mockNoteSheets.openWriteFlow).toHaveBeenCalled();

    mockPosts.set('own', post('own', { isOwner: true }));
    expect(labels(post('own'))).not.toContain('Add community note');
  });

  describe('Tip', () => {
    const tippable = (id: string, viewerState: Partial<HydratedPost['viewerState']> = {}) => {
      const item = post(id, viewerState);
      return { ...item, user: { ...item.user, tipsEnabled: true } } as HydratedPost;
    };

    beforeEach(() => {
      mockAuthorHasWallet = true;
      mockUseTipEligibility.mockClear();
    });

    it('is offered on a post whose author takes tips and has a wallet, and opens the tip sheet for that author and post', () => {
      const item = tippable('tip-1');
      const tip = rows(item).find((row) => row.label === 'tips.action.tip');
      expect(tip).toBeDefined();
      tip?.onPress();
      expect(mockOpenTipSheet).toHaveBeenCalledWith({
        creatorId: 'author-tip-1',
        creatorName: 'Author',
        postId: 'tip-1',
      });
    });

    it('is not offered when the author does not take tips, and their wallet is not even asked about', () => {
      expect(labels(post('tip-2'))).not.toContain('tips.action.tip');
      expect(mockUseTipEligibility).toHaveBeenCalledWith('author-tip-2', false);
    });

    it('waits for the author to have a wallet: hidden while it is missing or not known yet', () => {
      mockAuthorHasWallet = false;
      expect(labels(tippable('tip-walletless'))).not.toContain('tips.action.tip');
      mockAuthorHasWallet = undefined;
      expect(labels(tippable('tip-loading'))).not.toContain('tips.action.tip');
      expect(mockUseTipEligibility).toHaveBeenCalledWith('author-tip-loading', true);
    });

    it('is not offered on your own post, or to a post of your own account', () => {
      mockPosts.set('tip-own', tippable('tip-own', { isOwner: true }));
      expect(labels(tippable('tip-own'))).not.toContain('tips.action.tip');
      const mine = tippable('tip-mine');
      mine.user = { ...mine.user, id: 'viewer-1' };
      expect(labels(mine)).not.toContain('tips.action.tip');
    });

    it.each([false, true])(
      'keeps the tip sheet closed while requesting sign-in (cancelled: %s)',
      async (cancelled) => {
        const signIn = jest.fn(async () => {
          if (cancelled) throw new Error('Sign-in cancelled');
        });
        mockAuth = { user: null, canUsePrivateApi: false, signIn };
        rows(tippable('tip-3'))
          .find((row) => row.label === 'tips.action.tip')
          ?.onPress();
        await Promise.resolve();
        expect(signIn).toHaveBeenCalledTimes(1);
        expect(mockOpenTipSheet).not.toHaveBeenCalled();
      },
    );
  });
});
