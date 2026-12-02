import { PostVisibility } from '@mention/shared-types';
import type { HydratedPost } from '@mention/shared-types';

import { buildPostMenuActions, type PostMenuDeps, type PostMenuParams } from '../postMenuActions';
import { presentSheet } from '@/utils/sheet';
import { viewerQueryKeys } from '@/lib/viewerQueryKeys';
import type React from 'react';
import TestRenderer, { act } from 'react-test-renderer';

/**
 * Which actions the ⋯ menu offers, and for whom. The menu is built on press
 * (#1103) from the canonical post, so these are the branches that decide what a
 * reader may do to a post: owner-only settings, the personal 30-minute edit
 * window against a channel's permanent one, lanes only on original posts, and
 * the optimistic delete with its rollback.
 */

const mockStore = {
  removePostEverywhere: jest.fn(),
  removePostLocally: jest.fn(),
  reinsertPost: jest.fn(),
  updatePostEverywhere: jest.fn(),
  getPostFromDb: jest.fn(() => null),
};
// The menu localizes through the app's i18n; here each key reads as itself.
jest.mock('@/lib/i18n', () => ({ __esModule: true, default: { t: (key: string) => key } }));
jest.mock('@/stores/postsStore', () => ({ usePostsStore: { getState: () => mockStore } }));
jest.mock('@/utils/sheet', () => ({ presentSheet: jest.fn(() => Promise.resolve()) }));

const mockFeedService = {
  deletePost: jest.fn(async () => undefined),
  updatePostSettings: jest.fn(async () => undefined),
  stopCollabSharing: jest.fn(async () => ({ post: null })),
};
jest.mock('@/services/feedService', () => ({
  get feedService() {
    return mockFeedService;
  },
}));

const mockConfirm = jest.fn(async () => true);
jest.mock('@/utils/alerts', () => ({ confirmDialog: () => mockConfirm() }));

const mockToast = jest.fn();
jest.mock('@oxy.so/bloom/toast', () => ({ toast: (...args: unknown[]) => mockToast(...args) }));

const mockLessLikeThis = {
  say: jest.fn(async () => true),
  takeBack: jest.fn(async () => true),
};
jest.mock('@/services/lessLikeThisService', () => ({
  get lessLikeThisService() {
    return mockLessLikeThis;
  },
}));
const mockMute = { muteUser: jest.fn(async () => true) };
jest.mock('@/services/muteService', () => ({
  get muteService() {
    return mockMute;
  },
}));
const mockLanes = { mute: jest.fn(async () => undefined) };
jest.mock('@/services/lanesService', () => ({
  get lanesService() {
    return mockLanes;
  },
}));
const mockReport = { reportPost: jest.fn(async () => true) };
// Jest cannot run `import()`: each lazy sheet draws a stand-in that keeps the props it was handed.
interface ReportModalProps {
  onClose: () => void;
  onSubmit: (categories: string[], details: string) => Promise<void>;
}
let mockReportModalProps: ReportModalProps | undefined;
/** The props the report sheet's stand-in last drew with (read through a call, not narrowed). */
function reportModalProps(): ReportModalProps {
  if (!mockReportModalProps) throw new Error('the report sheet was not drawn');
  return mockReportModalProps;
}
jest.mock('react', () => {
  const R = jest.requireActual<typeof import('react')>('react');
  return {
    ...R,
    lazy: () => (props: ReportModalProps) => {
      mockReportModalProps = props;
      return null;
    },
  };
});
jest.mock('@/services/reportService', () => ({
  get reportService() {
    return mockReport;
  },
}));
const mockCommunities = {
  removePost: jest.fn(async () => undefined),
  ban: jest.fn(async () => undefined),
};
jest.mock('@/services/communityService', () => ({
  get communityService() {
    return mockCommunities;
  },
}));
jest.mock('@/stores/laneInvalidation', () => ({ noteLaneListsChanged: jest.fn() }));
// The submenus' rows have their own suite; here only which entries are submenus.
jest.mock('../PostMenuSubmenus.bloom', () => {
  // `PostSourcesSubmenu`, `PostReplySettingsSubmenu`, `PostLaneSubmenu`: the migrated module's view(s); each mocked component is drawn as the view's node.
  // The language is read when a view is drawn, not here: a factory runs mid-import.
  const mod = (() => ({
    PostLaneSubmenu: 'PostLaneSubmenu',
    PostReplySettingsSubmenu: 'PostReplySettingsSubmenu',
    PostSourcesSubmenu: 'PostSourcesSubmenu',
  }))() as Record<string, unknown>;
  // Each mocked view is its own element type: the view a TS importer imports is what it finds
  // drawn (`findByType(X)`, `element.type === X`). Called by a view, it is that element; drawn
  // by React (the marker prop), it draws the mock, whose hooks run in that draw. A node the mock
  // gives (a mock that was a view already) is drawn as that node.
  const drawing = '__bloomMockDrawn';
  const asView = (c: unknown) => {
    if (
      !(
        typeof c === 'function' ||
        typeof c === 'string' ||
        (typeof c === 'object' && c !== null && '$$typeof' in c)
      )
    )
      return c;
    const component =
      typeof c !== 'function' ||
      Boolean((c as { prototype?: { isReactComponent?: unknown } }).prototype?.isReactComponent);
    const View = (props?: Record<string, unknown>): unknown => {
      // The language's core entry: the root's source pulls in every family (454 modules under
      // jest-expo, seconds on a cold cache); these three are the core's.
      const { Embed, isNode, toElement } = jest.requireActual<
        typeof import('@oxy.so/bloom-language/core')
      >('@oxy.so/bloom-language/core');
      const { createElement, isValidElement } = jest.requireActual<typeof import('react')>('react');
      const given: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(props ?? {})) {
        // A node handed in a prop (the view's children) is the element the TS component took.
        if (k !== drawing)
          given[k] = isNode(v)
            ? toElement(v)
            : Array.isArray(v)
              ? v.map((x, i) => (isNode(x) ? toElement(x, i) : x))
              : v;
      }
      if (props?.[drawing] !== true)
        return Embed(createElement(View as never, { ...given, [drawing]: true }));
      if (component) return createElement(c as never, given);
      const out = (c as (props: object) => unknown)(given);
      return isValidElement(out) || out == null || typeof out === 'string'
        ? out
        : toElement(out as never);
    };
    return Object.assign(View, {
      displayName:
        (c as { displayName?: string; name?: string }).displayName ?? (c as { name?: string }).name,
    });
  };
  return {
    ...mod,
    PostSourcesSubmenu: asView(mod.PostSourcesSubmenu),
    PostReplySettingsSubmenu: asView(mod.PostReplySettingsSubmenu),
    PostLaneSubmenu: asView(mod.PostLaneSubmenu),
  };
});
const mockInvalidateCounts = jest.fn();
jest.mock('@/stores/profileCountsInvalidation', () => ({
  invalidateProfileCounts: (...args: unknown[]) => mockInvalidateCounts(...args),
}));

const mockClipboard = { setStringAsync: jest.fn(async (_text: string) => true) };
jest.mock('expo-clipboard', () => ({
  setStringAsync: (text: string) => mockClipboard.setStringAsync(text),
}));
jest.mock('@oxy.so/core', () => ({
  getNormalizedUserHandle: (user: { username?: string } | null) => user?.username ?? null,
}));

const NOW = Date.parse('2026-09-25T12:00:00.000Z');

function makePost(
  overrides: Partial<HydratedPost> = {},
  createdAt = '2026-09-25T11:50:00.000Z',
): HydratedPost {
  return {
    id: 'p1',
    user: { id: 'author-1', username: 'ana', name: { displayName: 'Ana' } },
    authors: [],
    content: { text: 'hi' },
    attachments: {},
    metadata: { visibility: PostVisibility.PUBLIC, createdAt, updatedAt: createdAt },
    engagement: { likes: 0, downvotes: 0, reposts: 0, replies: 0 },
    viewerState: {
      isOwner: false,
      isCollaborator: false,
      isLiked: false,
      isDownvoted: false,
      isReposted: false,
      isSaved: false,
    },
    permissions: { canReply: true, canDelete: false, canPin: false, canViewSources: false },
    ...overrides,
  } as HydratedPost;
}

const presentSheetMock = jest.mocked(presentSheet);
/** The surface each presented sheet is rendered with. */
const surface = { dismiss: jest.fn(), present: jest.fn() };
const router = { push: jest.fn() };
const queryClient = { invalidateQueries: jest.fn() };
const back = jest.fn();

const deps = {
  theme: { colors: { textSecondary: '#888', error: '#f00' } },
  viewerId: 'viewer-1',
  canUsePrivateApi: true,
  router,
  back,
  queryClient,
} as unknown as PostMenuDeps;

const withSources = (post: HydratedPost): HydratedPost => ({
  ...post,
  attachments: { ...post.attachments, sources: [{ url: 'https://example.test/a' }] },
});

function build(
  params: Partial<PostMenuParams> & { viewPost: HydratedPost },
  depOverrides: Partial<PostMenuDeps> = {},
) {
  return buildPostMenuActions(
    {
      isOwner: false,
      isPostDetail: false,
      canViewInsights: false,
      canStopSharing: false,
      isSaved: false,
      hasArticle: false,
      moderatesCommunity: false,
      onSave: jest.fn(async () => undefined),
      onOpenArticle: jest.fn(),
      onInsights: jest.fn(),
      ...params,
    },
    { ...deps, ...depOverrides },
  );
}

const labels = (actions: ReturnType<typeof build>) =>
  Object.values(actions)
    .flat()
    .map((action) => action.label);

beforeAll(() => {
  jest.useFakeTimers({ now: NOW });
});
afterAll(() => {
  jest.useRealTimers();
});
beforeEach(() => jest.clearAllMocks());

describe('who gets which actions', () => {
  it("offers a stranger's post save, lists, mute, report and copy link — no owner settings", () => {
    const actions = build({ viewPost: makePost() });
    expect(labels(actions)).toEqual(
      expect.arrayContaining([
        'postActions.save',
        'lists.addTo.menuItem',
        'postActions.muteUser',
        'postActions.reportPost',
        'postActions.copyLink',
      ]),
    );
    expect(labels(actions)).not.toContain('postActions.delete');
    expect(labels(actions)).not.toContain('postActions.edit');
    expect(labels(actions)).not.toContain('postActions.pinToProfile');
    expect(actions.insightsAction).toEqual([]);
  });

  // #1126: every one of these is a write on the viewer's account, so signed
  // out it could only answer 401. Reading actions stay.
  it('offers a signed-out reader only what needs no session', () => {
    const signedOut = { viewerId: undefined, canUsePrivateApi: false };
    const onLane = makePost({ lane: { id: 'l1', name: 'Dev notes' } as HydratedPost['lane'] });
    const actions = build({ viewPost: withSources(onLane), hasArticle: true }, signedOut);

    expect(labels(actions).sort()).toEqual(
      ['post.viewArticle', 'post.sources', 'postActions.copyLink'].sort(),
    );
    expect(actions.saveActionGroup).toEqual([]);
    expect(actions.addToListAction).toEqual([]);
    expect(actions.muteReportAction).toEqual([]);
    // A saved flag left over from a signed-in render must not bring Unsave back.
    expect(labels(build({ viewPost: onLane, isSaved: true }, signedOut))).not.toContain(
      'postActions.unsave',
    );
  });

  it('offers "show less like this" first, only where it is asked for, on another’s public post', () => {
    const offered = build({ viewPost: makePost(), recommendationFeed: 'for_you' });
    expect(offered.muteReportAction.map((a) => a.label)[0]).toBe('postActions.lessLikeThis');

    const hidden = makePost({
      metadata: { visibility: PostVisibility.FOLLOWERS_ONLY } as HydratedPost['metadata'],
    });
    for (const actions of [
      build({ viewPost: makePost() }),
      build({ viewPost: makePost(), recommendationFeed: 'for_you', isOwner: true }),
      build({ viewPost: hidden, recommendationFeed: 'for_you' }),
      build(
        { viewPost: makePost(), recommendationFeed: 'for_you' },
        { viewerId: undefined, canUsePrivateApi: false },
      ),
    ]) {
      expect(labels(actions)).not.toContain('postActions.lessLikeThis');
    }
  });

  it('offers a lane mute first when the post sits on a lane', () => {
    const actions = build({
      viewPost: makePost({ lane: { id: 'l1', name: 'Dev notes' } as HydratedPost['lane'] }),
    });
    expect(actions.muteReportAction.map((a) => a.label)).toEqual([
      'lanes.postActions.muteLane',
      'postActions.muteUser',
      'postActions.reportPost',
    ]);
  });

  it('offers the owner edit inside the 30-minute window, and not after it', () => {
    const fresh = build({ viewPost: makePost(), isOwner: true });
    expect(labels(fresh)).toEqual(
      expect.arrayContaining([
        'postActions.edit',
        'postActions.pinToProfile',
        'postActions.delete',
      ]),
    );
    const old = build({ viewPost: makePost({}, '2026-09-25T10:00:00.000Z'), isOwner: true });
    expect(labels(old)).not.toContain('postActions.edit');
    expect(labels(old)).toContain('postActions.delete');
  });

  it('keeps a channel post editable for its whole life', () => {
    const channelPost = makePost(
      {
        user: {
          id: 'chan',
          username: 'news',
          kind: 'channel',
          name: { displayName: 'News' },
        } as HydratedPost['user'],
      },
      '2025-01-01T00:00:00.000Z',
    );
    expect(labels(build({ viewPost: channelPost, isOwner: true }))).toContain('postActions.edit');
  });

  it('offers moving between lanes only on an original post, never a reply or a boost', () => {
    expect(labels(build({ viewPost: makePost(), isOwner: true }))).toContain(
      'lanes.postActions.moveToLane',
    );
    const reply = makePost({ parentPostId: 'parent' });
    expect(labels(build({ viewPost: reply, isOwner: true }))).not.toContain(
      'lanes.postActions.moveToLane',
    );
  });

  it('labels pin and engagement-count toggles by their current state', () => {
    const pinnedHidden = makePost({
      metadata: {
        visibility: PostVisibility.PUBLIC,
        createdAt: '2026-09-25T11:50:00.000Z',
        updatedAt: '2026-09-25T11:50:00.000Z',
        isPinned: true,
        hideEngagementCounts: true,
      },
    } as Partial<HydratedPost>);
    const found = labels(build({ viewPost: pinnedHidden, isOwner: true }));
    expect(found).toEqual(
      expect.arrayContaining(['postActions.unpinFromProfile', 'postActions.showEngagementCounts']),
    );
  });

  it('offers unsave on a saved post, insights and stop-sharing only when permitted, and article/sources when present', () => {
    const actions = build({
      viewPost: withSources(makePost()),
      isSaved: true,
      canViewInsights: true,
      canStopSharing: true,
      hasArticle: true,
    });
    expect(labels(actions)).toEqual(
      expect.arrayContaining([
        'postActions.unsave',
        'postActions.insights',
        'collab.stopSharing',
        'post.viewArticle',
        'post.sources',
      ]),
    );
  });
});

describe('what the actions do', () => {
  const entry = (actions: ReturnType<typeof build>, label: string) => {
    const found = Object.values(actions)
      .flat()
      .find((a) => a.label === label);
    if (!found) throw new Error(`no entry ${label}`);
    return found;
  };
  const find = (actions: ReturnType<typeof build>, label: string) => {
    const found = entry(actions, label);
    if ('submenu' in found) throw new Error(`${label} is a submenu`);
    return found;
  };

  it('deletes optimistically and leaves the detail screen', async () => {
    const post = makePost();
    await find(
      build({ viewPost: post, isOwner: true, isPostDetail: true }),
      'postActions.delete',
    ).onPress();
    expect(mockStore.removePostEverywhere).toHaveBeenCalledWith('p1');
    expect(back).toHaveBeenCalled();
    expect(mockFeedService.deletePost).toHaveBeenCalledWith('p1');
    expect(queryClient.invalidateQueries).toHaveBeenCalled();
    // The author's profile counters drop by one (#1140).
    expect(mockInvalidateCounts).toHaveBeenCalledWith(expect.anything(), 'author-1');
    expect(mockStore.reinsertPost).not.toHaveBeenCalled();
  });

  it('rolls a failed delete back and says so', async () => {
    mockFeedService.deletePost.mockRejectedValueOnce(new Error('500'));
    const post = makePost();
    await find(build({ viewPost: post, isOwner: true }), 'postActions.delete').onPress();
    expect(mockStore.reinsertPost).toHaveBeenCalledWith(post);
    expect(mockInvalidateCounts).not.toHaveBeenCalled();
    expect(mockToast).toHaveBeenCalledWith('postActions.failedToDeletePost', { type: 'error' });
    expect(back).not.toHaveBeenCalled();
  });

  it('does nothing when the delete is not confirmed', async () => {
    mockConfirm.mockResolvedValueOnce(false);
    await find(build({ viewPost: makePost(), isOwner: true }), 'postActions.delete').onPress();
    expect(mockStore.removePostEverywhere).not.toHaveBeenCalled();
  });

  it('pins through the settings endpoint and the store', async () => {
    await find(
      build({ viewPost: makePost(), isOwner: true }),
      'postActions.pinToProfile',
    ).onPress();
    expect(mockFeedService.updatePostSettings).toHaveBeenCalledWith('p1', { isPinned: true });
    expect(mockStore.updatePostEverywhere).toHaveBeenCalled();
  });

  it('toasts when a pin fails', async () => {
    mockFeedService.updatePostSettings.mockRejectedValueOnce(new Error('nope'));
    await find(
      build({ viewPost: makePost(), isOwner: true }),
      'postActions.pinToProfile',
    ).onPress();
    expect(mockToast).toHaveBeenCalledWith('postActions.failedToPinPost', { type: 'error' });
  });

  it('hides engagement counts through the settings endpoint', async () => {
    await find(
      build({ viewPost: makePost(), isOwner: true }),
      'postActions.hideEngagementCounts',
    ).onPress();
    expect(mockFeedService.updatePostSettings).toHaveBeenCalledWith('p1', {
      hideEngagementCounts: true,
    });
  });

  it('dispatches Insights through its host and opens other sheets through the shared presenter', () => {
    const onInsights = jest.fn();
    const actions = build({
      onInsights,
      viewPost: makePost({ lane: { id: 'l1', name: 'Dev' } as HydratedPost['lane'] }),
      isOwner: true,
      canViewInsights: true,
    });
    presentSheetMock.mockClear();
    find(actions, 'postActions.insights').onPress();
    expect(onInsights).toHaveBeenCalledTimes(1);
    expect(presentSheetMock).not.toHaveBeenCalled();
    const strangerActions = build({ viewPost: makePost() });
    for (const label of ['postActions.reportPost', 'lists.addTo.menuItem']) {
      presentSheetMock.mockClear();
      find(strangerActions, label).onPress();
      expect(presentSheetMock).toHaveBeenCalledTimes(1);
      expect(presentSheetMock.mock.calls[0][0](surface)).toBeTruthy();
    }
  });

  it('reports the post from the report sheet, and says when it failed', async () => {
    mockReportModalProps = undefined;
    presentSheetMock.mockClear();
    find(build({ viewPost: makePost() }), 'postActions.reportPost').onPress();
    let renderer: TestRenderer.ReactTestRenderer | undefined;
    await act(async () => {
      renderer = TestRenderer.create(
        presentSheetMock.mock.calls[0][0](surface) as React.ReactElement,
      );
    });
    const sheet = reportModalProps();
    await sheet.onSubmit(['spam'], 'details');
    expect(mockReport.reportPost).toHaveBeenCalledWith('p1', ['spam'], 'details');
    expect(mockToast).toHaveBeenCalledWith('postActions.thankYouReport', { type: 'success' });
    mockReport.reportPost.mockResolvedValueOnce(false);
    await sheet.onSubmit(['spam'], '');
    expect(mockToast).toHaveBeenCalledWith('postActions.failedToSubmitReport', { type: 'error' });
    sheet.onClose();
    expect(surface.dismiss).toHaveBeenCalledTimes(1);
    act(() => renderer?.unmount());
  });

  it('routes edit to the composer', () => {
    find(build({ viewPost: makePost(), isOwner: true }), 'postActions.edit').onPress();
    expect(router.push).toHaveBeenCalledWith('/compose?editPostId=p1');
  });

  it('mutes the author after confirmation', async () => {
    await find(build({ viewPost: makePost() }), 'postActions.muteUser').onPress();
    expect(mockMute.muteUser).toHaveBeenCalledWith('author-1', 'viewer-1');
    expect(mockToast).toHaveBeenCalledWith('postActions.userMuted', { type: 'success' });
  });

  it('mutes a lane after confirmation', async () => {
    const actions = build({
      viewPost: makePost({ lane: { id: 'l1', name: 'Dev' } as HydratedPost['lane'] }),
    });
    await find(actions, 'lanes.postActions.muteLane').onPress();
    expect(mockLanes.mute).toHaveBeenCalledWith('l1');
  });

  it('stops sharing a collaboration and drops the post when the server returns none', async () => {
    await find(
      build({ viewPost: makePost(), canStopSharing: true }),
      'collab.stopSharing',
    ).onPress();
    expect(mockFeedService.stopCollabSharing).toHaveBeenCalledWith('p1');
    expect(mockStore.removePostEverywhere).toHaveBeenCalledWith('p1');
  });

  it('copies the canonical post link', async () => {
    await find(build({ viewPost: makePost() }), 'postActions.copyLink').onPress();
    expect(mockClipboard.setStringAsync).toHaveBeenCalledWith('https://mention.earth/p/p1');
  });

  it('hands save and the article to the caller', () => {
    const onSave = jest.fn(async () => undefined);
    const onOpenArticle = jest.fn();
    const actions = build({ viewPost: makePost(), hasArticle: true, onSave, onOpenArticle });
    find(actions, 'postActions.save').onPress();
    find(actions, 'post.viewArticle').onPress();
    expect(onSave).toHaveBeenCalled();
    expect(onOpenArticle).toHaveBeenCalled();
  });

  /** The element a sheet action presented, unwrapped from its Suspense. */
  function sheetProps<P>(label: string, actions: ReturnType<typeof build>): P {
    presentSheetMock.mockClear();
    surface.dismiss.mockClear();
    find(actions, label).onPress();
    const suspense = presentSheetMock.mock.calls[0][0](surface) as {
      props: { children: { props: P } };
    };
    return suspense.props.children.props;
  }

  it('opens sources, reply options and lanes as submenus', () => {
    const actions = build({ viewPost: withSources(makePost()), isOwner: true });
    for (const label of [
      'post.sources',
      'postActions.replyOptions',
      'lanes.postActions.moveToLane',
    ]) {
      expect('submenu' in entry(actions, label)).toBe(true);
    }
  });

  it('submits a report and thanks the reader, or says it failed', async () => {
    const modal = sheetProps<{ onSubmit: (c: string[], d: string) => Promise<void> }>(
      'postActions.reportPost',
      build({ viewPost: makePost() }),
    );
    expect(presentSheetMock.mock.calls.at(-1)?.[1]).toEqual({ label: 'postActions.reportPost' });
    await modal.onSubmit(['spam'], 'details');
    expect(mockReport.reportPost).toHaveBeenCalledWith('p1', ['spam'], 'details');
    expect(mockToast).toHaveBeenCalledWith('postActions.thankYouReport', { type: 'success' });
    mockReport.reportPost.mockResolvedValueOnce(false);
    await modal.onSubmit(['spam'], '');
    expect(mockToast).toHaveBeenCalledWith('postActions.failedToSubmitReport', { type: 'error' });
  });

  it('keeps a collaboration the server still returns, and toasts a failed stop', async () => {
    const kept = makePost({ id: 'p1' });
    mockFeedService.stopCollabSharing.mockResolvedValueOnce({ post: kept } as never);
    await find(
      build({ viewPost: makePost(), canStopSharing: true }),
      'collab.stopSharing',
    ).onPress();
    expect(mockStore.updatePostEverywhere).toHaveBeenCalled();
    expect(mockStore.removePostEverywhere).not.toHaveBeenCalled();
    mockFeedService.stopCollabSharing.mockRejectedValueOnce(new Error('x'));
    await find(
      build({ viewPost: makePost(), canStopSharing: true }),
      'collab.stopSharing',
    ).onPress();
    expect(mockToast).toHaveBeenCalledWith('collab.stopSharingFailed', { type: 'error' });
  });

  it('says so when muting the author fails', async () => {
    mockMute.muteUser.mockResolvedValueOnce(false);
    await find(build({ viewPost: makePost() }), 'postActions.muteUser').onPress();
    expect(mockToast).toHaveBeenCalledWith('postActions.failedToMuteUser', { type: 'error' });
  });

  it('toasts a failed engagement-count toggle and a failed lane mute', async () => {
    mockFeedService.updatePostSettings.mockRejectedValueOnce(new Error('x'));
    await find(
      build({ viewPost: makePost(), isOwner: true }),
      'postActions.hideEngagementCounts',
    ).onPress();
    expect(mockToast).toHaveBeenCalledWith('postActions.failedToUpdateEngagement', {
      type: 'error',
    });
    mockLanes.mute.mockRejectedValueOnce(new Error('x'));
    const laneActions = build({
      viewPost: makePost({ lane: { id: 'l1', name: 'Dev' } as HydratedPost['lane'] }),
    });
    await find(laneActions, 'lanes.postActions.muteLane').onPress();
    expect(mockToast).toHaveBeenCalledWith('lanes.postActions.muteLaneFailed', { type: 'error' });
  });

  it("offers a community's moderator removal and a ban, and only them", async () => {
    const viewPost = makePost({
      community: {
        id: 'forum-1',
        username: 'forum',
        kind: 'community',
      } as HydratedPost['community'],
    });
    expect(labels(build({ viewPost }))).not.toContain('communities.postActions.remove');

    const moderated = build({ viewPost, moderatesCommunity: true });
    await find(moderated, 'communities.postActions.remove').onPress();
    expect(mockCommunities.removePost).toHaveBeenCalledWith('forum-1', 'p1');
    expect(mockStore.updatePostEverywhere).toHaveBeenCalledWith('p1', expect.any(Function));
    await find(moderated, 'communities.postActions.ban').onPress();
    expect(mockCommunities.ban).toHaveBeenCalledWith('forum-1', 'author-1');

    // A moderator's own post: removable, never a self-ban.
    const own = build({
      viewPost: makePost({
        user: { id: 'viewer-1', username: 'me', name: {} } as HydratedPost['user'],
        community: viewPost.community,
      }),
      moderatesCommunity: true,
    });
    expect(labels(own)).toContain('communities.postActions.remove');
    expect(labels(own)).not.toContain('communities.postActions.ban');

    // A refusal says so; a cancelled confirmation sends nothing.
    mockCommunities.removePost.mockRejectedValueOnce(new Error('403'));
    await find(moderated, 'communities.postActions.remove').onPress();
    expect(mockToast).toHaveBeenCalledWith('communities.postActions.removeFailed', {
      type: 'error',
    });
    mockCommunities.ban.mockRejectedValueOnce(new Error('403'));
    await find(moderated, 'communities.postActions.ban').onPress();
    expect(mockToast).toHaveBeenCalledWith('communities.postActions.banFailed', { type: 'error' });
    mockConfirm.mockResolvedValueOnce(false).mockResolvedValueOnce(false);
    mockCommunities.removePost.mockClear();
    mockCommunities.ban.mockClear();
    await find(moderated, 'communities.postActions.remove').onPress();
    await find(moderated, 'communities.postActions.ban').onPress();
    expect(mockCommunities.removePost).not.toHaveBeenCalled();
    expect(mockCommunities.ban).not.toHaveBeenCalled();
  });
});

describe('show less like this', () => {
  const tap = async () => {
    const actions = build({ viewPost: makePost(), recommendationFeed: 'explore' });
    const entry = actions.muteReportAction.find((a) => a.label === 'postActions.lessLikeThis');
    await entry?.onPress();
  };

  it('takes the post out of that feed once kept, and offers to undo', async () => {
    await tap();

    expect(mockLessLikeThis.say).toHaveBeenCalledWith('p1', 'viewer-1');
    expect(mockStore.removePostLocally).toHaveBeenCalledWith('p1', 'explore');
    expect(mockStore.removePostEverywhere).not.toHaveBeenCalled();

    const [message, options] = mockToast.mock.calls[0] as [
      string,
      { action: { label: string; onClick: () => void } },
    ];
    expect(message).toBe('postActions.lessLikeThisDone');
    expect(options.action.label).toBe('postActions.lessLikeThisUndo');
    options.action.onClick();
    await Promise.resolve();
    await Promise.resolve();
    expect(mockLessLikeThis.takeBack).toHaveBeenCalledWith('p1', 'viewer-1');
    expect(mockToast).toHaveBeenLastCalledWith('postActions.lessLikeThisUndone', {
      type: 'success',
    });
  });

  it('reads the Settings list again after a tap and after its undo', async () => {
    const list = { queryKey: viewerQueryKeys.lessLikeThisList('viewer-1') };
    queryClient.invalidateQueries.mockClear();
    await tap();
    expect(queryClient.invalidateQueries.mock.calls).toEqual([[list]]);

    (mockToast.mock.calls[0][1] as { action: { onClick: () => void } }).action.onClick();
    await Promise.resolve();
    await Promise.resolve();
    expect(queryClient.invalidateQueries.mock.calls).toEqual([[list], [list]]);
  });

  it('says when the undo is not kept', async () => {
    mockLessLikeThis.takeBack.mockResolvedValueOnce(false);
    await tap();
    (mockToast.mock.calls[0][1] as { action: { onClick: () => void } }).action.onClick();
    await Promise.resolve();
    await Promise.resolve();
    expect(mockToast).toHaveBeenLastCalledWith('postActions.lessLikeThisUndoFailed', {
      type: 'error',
    });
    // Only the tap changed the list.
    expect(queryClient.invalidateQueries).toHaveBeenCalledTimes(1);
  });

  it('leaves the feed as it is when it was not kept', async () => {
    mockLessLikeThis.say.mockResolvedValueOnce(false);
    await tap();

    expect(mockStore.removePostLocally).not.toHaveBeenCalled();
    expect(queryClient.invalidateQueries).not.toHaveBeenCalled();
    expect(mockToast).toHaveBeenCalledWith('postActions.lessLikeThisFailed', { type: 'error' });
  });
});
