import type React from 'react';
import TestRenderer, { act } from 'react-test-renderer';
import { PostVisibility } from '@mention/shared-types';
import type { HydratedAuthor, HydratedPost, PostUser } from '@mention/shared-types';

import PostItem from '../PostItem';
import type { NestedPostRenderer } from '../../Post/Attachments/PostAttachmentNested';

/**
 * `PostItem` decides two things about authorship that only it can see, and both
 * are invisible from `PostHeader`'s own tests:
 *
 *  1. WHICH HEADING the author dialog opens with. A signed channel post reaches
 *     the same panel as a collaboration, and only the byline roles distinguish
 *     them — `writer` exists on no other byline, so it, not the account kind, is
 *     what picks "Published by" over "Collaborators".
 *  2. THAT THE BOOSTER REACHES THE HEADER AT ALL. `PostHeader` pairs and
 *     reorders the avatar cluster from `boostedBy`; the prop sat declared and
 *     unpassed, so every one of those rules was dead code in the app while
 *     passing its own unit tests. This pins the wire, and pins that the id in it
 *     is the one `HydratedAuthor.id` is compared against — the two coming from
 *     different id spaces is the failure that reorders nothing, silently.
 */

interface CapturedHeaderProps {
  children?: React.ReactNode;
  contextTop?: React.ReactNode;
  boostedBy?: PostUser;
  date?: string;
  authors?: HydratedAuthor[];
  onPressCollaborators?: () => void;
}
const mockHeaderProps: CapturedHeaderProps[] = [];
jest.mock('../../Post/PostHeader', () => ({
  __esModule: true,
  default: (props: CapturedHeaderProps) => {
    mockHeaderProps.push(props);
    return (
      <>
        {props.contextTop}
        {props.children}
      </>
    );
  },
}));

/**
 * How the test reads what `PostItem` handed the dialog surface: a `<Suspense>`
 * wrapping the lazy author panel. The panel's own `title` is a SEPARATE prop
 * from the dialog's `label`, and a fix that sets only one leaves the other's
 * header wrong, so both are read.
 */
interface AuthorPanelProps {
  title?: string;
}
interface CapturedDialog {
  label: string;
  render: (
    close: () => void,
  ) => React.ReactElement<{ children?: React.ReactElement<AuthorPanelProps> }>;
}
const mockDialogs: CapturedDialog[] = [];
jest.mock('@/utils/sheet', () => ({
  presentSheet: (
    render: (surface: { dismiss: () => void }) => React.ReactElement,
    options?: { label?: string },
  ) => {
    mockDialogs.push({
      label: options?.label ?? '',
      render: (close) => render({ dismiss: close }) as ReturnType<CapturedDialog['render']>,
    });
    return Promise.resolve();
  },
}));

jest.mock('expo-router', () => ({
  Link: 'Link',
  useRouter: () => ({ push: jest.fn() }),
  usePathname: () => '/',
}));

jest.mock('../../../stores/postsStore', () => ({ usePostSelector: () => undefined }));

jest.mock('@/stores/threadHoverStore', () => ({
  useThreadHoverStore: (selector: (state: unknown) => unknown) =>
    selector({ setHoveredSlice: () => undefined, hoveredSliceKey: null }),
}));

jest.mock('@oxy.so/bloom/theme', () => ({
  ...require('@/test-support/bloomTokenStyles'),
  useTheme: () => ({ colors: { textSecondary: '#8899a6', border: '#e1e8ed' } }),
}));
jest.mock('@oxy.so/bloom/hooks', () => ({ useImagePreload: () => undefined }));
jest.mock('@oxy.so/bloom/subtle-hover', () => ({ SubtleHover: () => null }));

jest.mock('../../Post/Boost/BoostAction', () => ({ BoostAction: () => null }));
jest.mock('../../Post/PostContentText', () => ({ __esModule: true, default: 'PostContentText' }));
jest.mock('../../Post/PostLaneChip', () => ({ __esModule: true, default: () => null }));
jest.mock('../../Post/ContentWarning.bloom', () => {
  // `ContentWarning`: the migrated module's view(s); each mocked component is drawn as the view's node.
  // The language is read when a view is drawn, not here: a factory runs mid-import.
  const mod = (() => ({ __esModule: true, ContentWarning: () => null }))() as Record<
    string,
    unknown
  >;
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
  return { ...mod, ContentWarning: asView(mod.ContentWarning) };
});
jest.mock('../../Post/PostActions', () => ({ __esModule: true, default: 'PostActions' }));
jest.mock('../../Post/PostDetailStats', () => ({ __esModule: true, default: 'PostDetailStats' }));
jest.mock('../../Post/PostLocation.bloom', () => ({ __esModule: true, PostLocation: () => null }));
jest.mock('../../Post/PostAttachmentsRow', () => ({
  __esModule: true,
  default: ({
    nestedPost,
    nestingDepth,
    renderNestedPost,
  }: {
    nestedPost?: HydratedPost;
    nestingDepth: number;
    renderNestedPost?: NestedPostRenderer;
  }) => {
    if (!nestedPost || !renderNestedPost) return null;
    const Nested = jest.requireActual('../../Post/Attachments/PostAttachmentNested').default;
    return (
      <Nested nestedPost={nestedPost} nestingDepth={nestingDepth} renderPost={renderNestedPost} />
    );
  },
}));
jest.mock('@/hooks/usePostLanguagePicker', () => ({
  usePostLanguagePicker: () => () => undefined,
}));
jest.mock('../../ProfileHoverCard', () => ({
  ProfileHoverCard: ({ children }: { children: React.ReactNode }) => children,
}));

// The row's commands come from the app's one controller; these tests are about
// what the row RENDERS, so the commands are inert.
jest.mock('../postInteractions', () => {
  const commands = new Proxy({}, { get: () => () => undefined });
  return { usePostInteractions: () => commands };
});
jest.mock('@/hooks/usePostLanguage', () => ({
  usePostLanguage: () => ({
    options: [],
    activeTag: null,
    displayText: null,
    isTranslating: false,
    isTranslated: false,
    canTranslate: false,
    selectLanguage: () => undefined,
    toggleReaderTranslation: () => undefined,
  }),
}));

jest.mock('@/components/common/ActionMenu.bloom', () => ({ showActionMenu: () => undefined }));
jest.mock('@/utils/feedTelemetry', () => ({ reportFeedInteraction: () => undefined }));

jest.mock('@oxy.so/core', () => ({
  getNormalizedUserHandle: (user: { username?: string } | null | undefined) =>
    user?.username ?? null,
}));

// Resolves against the real `en.json` and ignores `defaultValue`: the headings
// are the assertion, so a deleted key must render its raw name and fail rather
// than fall back to a default that reads identically.
jest.mock('react-i18next', () => {
  const i18n = require('i18next').createInstance();
  i18n.init({
    lng: 'en',
    keySeparator: false,
    initImmediate: false,
    resources: { en: { translation: require('@/locales/en.json') } },
  });
  return { useTranslation: () => ({ t: i18n.t.bind(i18n) }) };
});

// --- fixtures ---

const channel: HydratedAuthor = {
  id: 'acct-notas',
  username: 'notas',
  kind: 'channel',
  name: { displayName: 'Notas de Nate' },
  role: 'owner',
  status: 'accepted',
};

const writer: HydratedAuthor = {
  id: 'acct-nate',
  username: 'nate',
  kind: 'personal',
  name: { displayName: 'Nate Isern' },
  role: 'writer',
  status: 'accepted',
};

const owner: HydratedAuthor = {
  id: 'acct-ana',
  username: 'ana',
  kind: 'personal',
  name: { displayName: 'Ana Torres' },
  role: 'owner',
  status: 'accepted',
};

const collaborator: HydratedAuthor = {
  id: 'acct-luis',
  username: 'luis',
  kind: 'personal',
  name: { displayName: 'Luis Prado' },
  role: 'collaborator',
  status: 'accepted',
};

const reposterUser: PostUser = {
  id: 'acct-mar',
  username: 'mar',
  kind: 'personal',
  name: { displayName: 'Mar Ruiz' },
};

function postWith(authors: HydratedAuthor[]): HydratedPost {
  return {
    id: 'post-1',
    user: authors[0],
    authors,
    content: { text: 'hola' },
    attachments: {},
    metadata: {
      visibility: PostVisibility.PUBLIC,
      createdAt: '2026-08-01T10:00:00.000Z',
      updatedAt: '2026-08-01T10:00:00.000Z',
    },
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
  };
}

function render(element: React.ReactElement) {
  act(() => {
    TestRenderer.create(element);
  });
}

/** The props of the header this render produced. */
function lastHeader(): CapturedHeaderProps {
  return mockHeaderProps[mockHeaderProps.length - 1];
}

/**
 * Opens the author dialog the way the avatar cluster does. The element tree is
 * read rather than rendered: the panel is `lazy()`, so resolving it would only
 * re-assert the prop through another mock.
 */
function openAuthorDialog(): { label: string; panelTitle?: string } {
  act(() => {
    lastHeader().onPressCollaborators?.();
  });
  const dialog = mockDialogs[mockDialogs.length - 1];
  return {
    label: dialog.label,
    panelTitle: dialog.render(() => undefined).props.children?.props.title,
  };
}

describe('PostItem author dialog heading', () => {
  beforeEach(() => {
    mockHeaderProps.length = 0;
    mockDialogs.length = 0;
  });

  it('says "Published by" when the byline names a writer — nobody co-authored anything', () => {
    render(<PostItem post={postWith([channel, writer])} />);
    expect(openAuthorDialog()).toEqual({ label: 'Published by', panelTitle: 'Published by' });
  });

  it('says "Collaborators" for a genuine collaboration', () => {
    render(<PostItem post={postWith([owner, collaborator])} />);
    expect(openAuthorDialog()).toEqual({ label: 'Collaborators', panelTitle: 'Collaborators' });
  });

  it('does not open at all for a solo post', () => {
    render(<PostItem post={postWith([owner])} />);
    expect(lastHeader().onPressCollaborators).toBeUndefined();
  });
});

it('omits the creation timestamp from the scheduled preview card', () => {
  const post = postWith([owner]);
  render(<PostItem post={post} />);
  expect(lastHeader().date).toBe(post.metadata.createdAt);

  render(
    <PostItem
      post={{
        ...post,
        metadata: {
          ...post.metadata,
          status: 'scheduled',
          scheduledFor: '2099-01-01T12:00:00.000Z',
        },
      }}
    />,
  );
  expect(lastHeader().date).toBeUndefined();
});

describe('PostItem boost wiring', () => {
  beforeEach(() => {
    mockHeaderProps.length = 0;
    mockDialogs.length = 0;
  });

  it('hands the header the BOOSTER, in the id space the authors carry', () => {
    // `feedRows` unwraps a boost into (original post, `repostedBy` = the boost
    // actor), and both that actor and every `authors[]` entry are the canonical
    // Oxy `PostUser` keyed by Oxy user id — so the header's `id` comparison
    // finds a match when there is one.
    render(<PostItem post={postWith([channel, writer])} repostedBy={writer} />);
    expect(lastHeader().boostedBy?.id).toBe(writer.id);
    expect(lastHeader().authors?.map((author) => author.id)).toContain(lastHeader().boostedBy?.id);
  });

  it('hands over an outside booster too — the header decides what to do with them', () => {
    render(<PostItem post={postWith([owner])} repostedBy={reposterUser} />);
    expect(lastHeader().boostedBy?.id).toBe(reposterUser.id);
    expect(lastHeader().authors?.map((author) => author.id)).not.toContain(reposterUser.id);
  });

  it('leaves it unset when no boost surfaced the row', () => {
    render(<PostItem post={postWith([channel, writer])} />);
    expect(lastHeader().boostedBy).toBeUndefined();
  });
});

it('renders a hydrated quote in the same commit as its parent, without an empty suspense frame', () => {
  mockHeaderProps.length = 0;
  const quote = { ...postWith([writer]), id: 'quoted-post' };
  render(<PostItem post={{ ...postWith([owner]), quotedPost: quote }} />);
  expect(mockHeaderProps.map((header) => header.authors?.[0]?.id)).toEqual([owner.id, writer.id]);
});

it.each([false, true])(
  'updates quote availability without editing its parent (detail=%s)',
  (isPostDetail) => {
    const parent = postWith([owner]);
    const quote = {
      ...postWith([writer]),
      id: 'quoted-post',
      content: { text: 'Quoted original' },
    };
    let renderer: TestRenderer.ReactTestRenderer | undefined;
    act(() => {
      renderer = TestRenderer.create(<PostItem post={parent} isPostDetail={isPostDetail} />);
    });
    if (!renderer) throw new Error('Post render did not complete');
    const tree = renderer;
    const text = () => JSON.stringify(tree.toJSON());
    expect(text()).not.toContain('Quoted original');
    act(() =>
      tree.update(<PostItem post={{ ...parent, quotedPost: quote }} isPostDetail={isPostDetail} />),
    );
    expect(text()).toContain('Quoted original');
    act(() =>
      tree.update(<PostItem post={{ ...parent, quotedPost: null }} isPostDetail={isPostDetail} />),
    );
    expect(text()).not.toContain('Quoted original');
    act(() => tree.unmount());
  },
);

it('aligns focused actions with the full-width text and keeps them before metadata', () => {
  let feed: TestRenderer.ReactTestRenderer | undefined;
  let detail: TestRenderer.ReactTestRenderer | undefined;
  act(() => {
    feed = TestRenderer.create(<PostItem post={postWith([owner])} />);
    detail = TestRenderer.create(<PostItem post={postWith([owner])} isPostDetail />);
  });
  if (!feed || !detail) throw new Error('Post render did not complete');
  const host = (tree: TestRenderer.ReactTestRenderer, name: string) =>
    tree.root.findAll((node) => typeof node.type === 'string' && node.type === name)[0];
  const feedActions = host(feed, 'PostActions');
  const detailActions = host(detail, 'PostActions');
  expect(feedActions.parent?.props.style).toEqual({ paddingLeft: 64, paddingRight: 12 });
  const bodyInset = host(detail, 'PostContentText').parent?.props.style.paddingHorizontal;
  expect(detailActions.parent?.props.style).toEqual({
    paddingLeft: bodyInset,
    paddingRight: bodyInset,
  });
  const rendered = JSON.stringify(detail.toJSON());
  expect(rendered.indexOf('PostActions')).toBeLessThan(rendered.indexOf('PostDetailStats'));
  expect(host(detail, 'PostContentText').parent?.props.style.paddingHorizontal).toBe(12);
  expect(lastHeader().children).toBeNull();
  act(() => {
    feed?.unmount();
    detail?.unmount();
  });
});

it.each([false, true])(
  'updates the paid Boost action from hydration (detail=%s)',
  (isPostDetail) => {
    const post = postWith([owner]);
    const promotionBalance = { currency: 'EUR', amount: 0 };
    let renderer: TestRenderer.ReactTestRenderer | undefined;
    act(() => {
      renderer = TestRenderer.create(
        <PostItem post={{ ...post, promotionBalance }} isPostDetail={isPostDetail} />,
      );
    });
    if (!renderer) throw new Error('Post render did not complete');
    const tree = renderer;
    const action = () =>
      tree.root.find((node) => String(node.type) === 'PostActions').props.promotionAction;
    expect(action().props).toMatchObject({
      postId: post.id,
      authorId: owner.id,
      balance: promotionBalance,
    });
    act(() => tree.update(<PostItem post={post} isPostDetail={isPostDetail} />));
    expect(action()).toBeUndefined();
    act(() => tree.unmount());
  },
);

it('shows only the supplied social reason, updates recycled rows and opens the liked post', () => {
  const parent = postWith([owner]);
  const socialContext = {
    type: 'likedBy' as const,
    postId: parent.id,
    actors: [writer, owner],
    total: 4,
  };
  let renderer: TestRenderer.ReactTestRenderer | undefined;
  act(() => {
    renderer = TestRenderer.create(<PostItem post={parent} socialContext={socialContext} />);
  });
  if (!renderer) throw new Error('Post render did not complete');
  const tree = renderer;
  const label = 'Liked by Nate Isern, Ana Torres and 2 others';
  const button = tree.root.findAll(
    (node) => node.props.accessibilityRole === 'button' && node.props.accessibilityLabel === label,
  )[0];
  expect(button).toBeDefined();
  const stopPropagation = jest.fn();
  act(() => button.props.onPress({ stopPropagation }));
  expect(stopPropagation).toHaveBeenCalledTimes(1);
  const dialog = mockDialogs[mockDialogs.length - 1];
  expect(dialog.label).toBe('Likes');
  expect(dialog.render(() => undefined).props.children?.props).toMatchObject({
    postId: parent.id,
    type: 'likes',
  });
  act(() =>
    tree.update(
      <PostItem post={parent} socialContext={{ ...socialContext, actors: [writer], total: 1 }} />,
    ),
  );
  expect(JSON.stringify(tree.toJSON())).toContain('Liked by Nate Isern');
  expect(JSON.stringify(tree.toJSON())).not.toContain('2 others');
  act(() => tree.update(<PostItem post={parent} />));
  expect(JSON.stringify(tree.toJSON())).not.toContain('Liked by');
  act(() => tree.unmount());
});

it('does not infer likes from counts or apply another post’s social context', () => {
  const parent = postWith([owner]);
  for (const context of [
    undefined,
    { type: 'likedBy' as const, postId: 'other-post', actors: [writer], total: 1 },
    { type: 'likedBy' as const, postId: parent.id, actors: [], total: 7 },
  ]) {
    let renderer: TestRenderer.ReactTestRenderer | undefined;
    act(() => {
      renderer = TestRenderer.create(<PostItem post={parent} socialContext={context} />);
    });
    if (!renderer) throw new Error('Post render did not complete');
    expect(JSON.stringify(renderer.toJSON())).not.toContain('Liked by');
    act(() => renderer?.unmount());
  }
});

it('keeps quote commentary with a generic unavailable subject, then replaces the placeholder', () => {
  const parent = {
    ...postWith([owner]),
    quotedPostUnavailable: true,
    content: { text: 'My commentary' },
  };
  let renderer: TestRenderer.ReactTestRenderer | undefined;
  act(() => {
    renderer = TestRenderer.create(<PostItem post={parent} />);
  });
  if (!renderer) throw new Error('Post render did not complete');
  const tree = renderer;
  expect(JSON.stringify(tree.toJSON())).toContain('My commentary');
  expect(JSON.stringify(tree.toJSON())).toContain('This quoted post is unavailable');
  act(() =>
    tree.update(
      <PostItem
        post={{
          ...parent,
          quotedPostUnavailable: undefined,
          quotedPost: { ...postWith([writer]), id: 'original' },
        }}
      />,
    ),
  );
  expect(JSON.stringify(tree.toJSON())).not.toContain('This quoted post is unavailable');
  act(() => tree.unmount());
});

it('opens repost evidence as reposts and does not repeat the same structural booster', () => {
  const parent = postWith([owner]);
  const context = { type: 'boostedBy' as const, postId: parent.id, actors: [writer], total: 1 };
  let renderer: TestRenderer.ReactTestRenderer | undefined;
  act(() => {
    renderer = TestRenderer.create(<PostItem post={parent} socialContext={context} />);
  });
  if (!renderer) throw new Error('Post render did not complete');
  const tree = renderer;
  const button = tree.root.findAll(
    (node) =>
      node.props.accessibilityRole === 'button' &&
      node.props.accessibilityLabel === 'Reposted by Nate Isern',
  )[0];
  expect(button).toBeDefined();
  expect(JSON.stringify(tree.toJSON())).not.toContain('Liked by');
  act(() => button.props.onPress({ stopPropagation: jest.fn() }));
  const dialog = mockDialogs[mockDialogs.length - 1];
  expect(dialog.render(() => undefined).props.children?.props).toMatchObject({
    postId: parent.id,
    type: 'reposts',
  });
  act(() => tree.update(<PostItem post={parent} repostedBy={writer} socialContext={context} />));
  expect(
    tree.root.findAll(
      (node) =>
        node.props.accessibilityRole === 'button' &&
        node.props.accessibilityLabel === 'Reposted by Nate Isern',
    ),
  ).toHaveLength(0);
  expect(JSON.stringify(tree.toJSON())).toContain('Reposted by');
  act(() => tree.unmount());
});

it.each([
  { detail: true, nested: false, owned: true, enabled: true },
  { detail: false, nested: false, owned: true, enabled: false },
  { detail: true, nested: true, owned: true, enabled: false },
  { detail: true, nested: false, owned: false, enabled: false },
])(
  'offers the direct Insights action only for the owned focused detail: %j',
  ({ detail, nested, owned, enabled }) => {
    const post = postWith([owner]);
    post.viewerState = { ...post.viewerState, isOwner: owned };
    const openPanel = jest.fn(() => true);
    let renderer: TestRenderer.ReactTestRenderer | undefined;
    act(() => {
      renderer = TestRenderer.create(
        <PostItem
          post={post}
          isPostDetail={detail}
          isNested={nested}
          openPostEngagement={openPanel}
        />,
      );
    });
    if (!renderer) throw new Error('Post did not render');
    const action = renderer.root.findAll(
      (node) => typeof node.type === 'string' && String(node.type) === 'PostActions',
    )[0]?.props.onInsightsPress;
    if (enabled) {
      expect(action).toEqual(expect.any(Function));
      act(() => action());
      expect(openPanel).toHaveBeenCalledWith(post.id, 'insights');
    } else expect(action).toBeUndefined();
    act(() => renderer?.unmount());
  },
);
