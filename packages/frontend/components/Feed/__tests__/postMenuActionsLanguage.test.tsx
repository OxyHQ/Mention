import { PostVisibility } from '@mention/shared-types';
import type { HydratedPost } from '@mention/shared-types';

import { buildPostMenuActions, type PostMenuDeps, type PostMenuParams } from '../postMenuActions';
import { appI18n, initializeI18n } from '@/lib/i18n';
import es from '@/locales/es.json';

/**
 * The post menu takes no `t`: its labels come from the app's i18n when the menu is built, so
 * they are in the language the app is in when it opens. The fixtures are postMenuActions.test.tsx's.
 */

jest.mock('@/utils/storage', () => ({ Storage: { get: jest.fn(async () => 'en-US') } }));
jest.mock('@oxy.so/core/logger', () => ({
  logger: { error: jest.fn() },
  createLogger: () => ({ error: jest.fn(), warn: jest.fn(), info: jest.fn(), debug: jest.fn() }),
}));
const mockStore = {
  removePostEverywhere: jest.fn(),
  reinsertPost: jest.fn(),
  updatePostEverywhere: jest.fn(),
  getPostFromDb: jest.fn(() => null),
};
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
jest.mock('@/services/lessLikeThisService', () => ({ lessLikeThisService: {} }));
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

beforeAll(async () => {
  await initializeI18n('en-US');
  // What `setLanguage`'s loader adds (Jest's vm has no `import()`, as in lib/__tests__/i18n.test.ts).
  appI18n.addResourceBundle('es-ES', 'translation', es);
});
afterAll(async () => {
  await appI18n.changeLanguage('en-US');
});

it('labels the menu in the language the app is in when it opens', async () => {
  await appI18n.changeLanguage('en-US');
  const english = labels(build({ viewPost: makePost() }));
  expect(english).toEqual(expect.arrayContaining(['Save', 'Copy link']));

  await appI18n.changeLanguage('es-ES');
  const spanish = labels(build({ viewPost: makePost() }));
  expect(spanish).toEqual(expect.arrayContaining(['Guardar', 'Copiar enlace']));
  expect(spanish).toHaveLength(english.length);
});
