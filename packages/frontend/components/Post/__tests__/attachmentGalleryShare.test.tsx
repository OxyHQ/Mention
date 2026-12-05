import TestRenderer, { act } from 'react-test-renderer';

import PostAttachmentsRow from '../PostAttachmentsRow';
import { resetReaderState, revealMedia } from '@/stores/readerStateStore';
import type { HydratedPostSummary } from '@mention/shared-types';
import type { NestedPostRenderer } from '../Attachments/PostAttachmentNested';

type Captured = { kind: string; props: Record<string, unknown> };
const captured: Captured[] = [];
const capture = (kind: string) => (props: Record<string, unknown>) => {
  captured.push({ kind, props });
  return null;
};

const captureNode = (kind: string) => (props: Record<string, unknown>) => {
  captured.push({ kind, props });
  // A `.bloom` view is called for its node; an empty one stands in for the card.
  return jest
    .requireActual<typeof import('@oxy.so/bloom-language/core')>('@oxy.so/bloom-language/core')
    .Embed(null);
};
jest.mock('../Attachments', () => ({
  PostAttachmentMedia: capture('media'),
  PostAttachmentArticle: capture('article'),
  PostAttachmentLink: capture('link'),
  PostAttachmentExternalEmbed: capture('embed'),
  PostAttachmentPoll: capture('poll'),
  PostAttachmentNested: ({
    nestedPost,
    renderPost,
    nestingDepth,
  }: {
    nestedPost: HydratedPostSummary;
    renderPost: NestedPostRenderer;
    nestingDepth: number;
  }) => renderPost(nestedPost, nestingDepth + 1),
  PostAttachmentEvent: capture('event'),
  PostAttachmentRoom: capture('room'),
}));
jest.mock('../Attachments/HomiioCaseCard.bloom', () => ({ HomiioCaseCard: captureNode('homiio') }));
jest.mock('@/components/Podcast/PostPodcastAttachment.bloom', () => {
  // `PostPodcastAttachment`: the migrated module's view(s); each mocked component is drawn as the view's node.
  // The language is read when a view is drawn, not here: a factory runs mid-import.
  const mod = (() => ({
    PostPodcastAttachment: capture('podcast'),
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
  return { ...mod, PostPodcastAttachment: asView(mod.PostPodcastAttachment) };
});
jest.mock('@/components/Post/JobCard', () => ({ __esModule: true, default: capture('job') }));
jest.mock('@/lib/oxyServices', () => ({
  oxyServices: { assets: { renderUrl: (id: string) => `https://cdn/${id}` } },
}));
jest.mock('expo-router', () => ({ useRouter: () => ({ push: jest.fn() }) }));
const mockOpen = jest.fn();
jest.mock('@/components/common/LazyZoomableGallery', () => {
  const React = jest.requireActual('react');
  return {
    LazyZoomableGallery: React.forwardRef(function MockLazyZoomableGallery(
      _props: unknown,
      ref: unknown,
    ) {
      React.useImperativeHandle(ref, () => ({ open: mockOpen }));
      return null;
    }),
  };
});
jest.mock('@oxy.so/bloom/media-flight', () => ({
  useMediaFlight: () => ({ registerAnchor: jest.fn(), measureAnchor: jest.fn(), flyTo: jest.fn() }),
}));
jest.mock('@/stores/videoPlayerRegistry', () => ({
  holdAcrossTransition: jest.fn(),
  peekVideoPlayer: () => undefined,
  videoPlayerKey: (postId: string, mediaId: string) => `${postId}:${mediaId}`,
}));
jest.mock('@/utils/mediaUrls', () => ({
  videoPosterUrl: (id: string) => `https://cdn/${id}?poster`,
}));
jest.mock('@/stores/externalEmbedsStore', () => ({
  useExternalEmbedsStore: (selector: (s: { prefs: Record<string, unknown> }) => unknown) =>
    selector({ prefs: {} }),
}));

const privateMedia = (id: string) => ({
  id,
  type: 'image' as const,
  url: `https://media.test/${id}?token=fixture`,
});

afterEach(() => {
  captured.length = 0;
  mockOpen.mockClear();
});

it('shares the quoted post permalink for its own image, not the outer post or media URL', () => {
  const quotedPost = { id: 'quoted' } as HydratedPostSummary;
  let tree!: TestRenderer.ReactTestRenderer;
  act(() => {
    tree = TestRenderer.create(
      <PostAttachmentsRow
        postId="outer"
        media={[privateMedia('outer-image')]}
        nestedPost={quotedPost}
        renderNestedPost={(post) => (
          <PostAttachmentsRow postId={post.id} media={[privateMedia('quoted-image')]} />
        )}
      />,
    );
  });
  const media = captured.filter((item) => item.kind === 'media');
  expect(media).toHaveLength(2);
  act(() => (media[0].props.onPress as () => void)());
  expect(mockOpen).toHaveBeenLastCalledWith(
    [expect.objectContaining({ shareUrl: 'https://mention.earth/p/outer' })],
    0,
    undefined,
  );
  act(() => (media[1].props.onPress as () => void)());
  expect(mockOpen).toHaveBeenLastCalledWith(
    [expect.objectContaining({ shareUrl: 'https://mention.earth/p/quoted' })],
    0,
    undefined,
  );
  act(() => tree.unmount());
});

it('disables sharing if the post id is absent', () => {
  let tree!: TestRenderer.ReactTestRenderer;
  act(() => {
    tree = TestRenderer.create(<PostAttachmentsRow media={[privateMedia('image')]} />);
  });
  const media = captured.find((item) => item.kind === 'media');
  if (!media) throw new Error('Expected image');
  act(() => (media.props.onPress as () => void)());
  expect(mockOpen).toHaveBeenCalledWith(
    [expect.objectContaining({ shareUrl: null })],
    0,
    undefined,
  );
  act(() => tree.unmount());
});

it('opens a sensitive post’s viewer only on the images the reader revealed', () => {
  let tree!: TestRenderer.ReactTestRenderer;
  act(() => resetReaderState());
  act(() => {
    tree = TestRenderer.create(
      <PostAttachmentsRow
        postId="flagged"
        sensitive
        media={[privateMedia('one'), privateMedia('two'), privateMedia('three')]}
      />,
    );
  });
  act(() => {
    revealMedia('flagged', 'one');
    revealMedia('flagged', 'three');
  });
  const third = captured.filter((item) => item.kind === 'media')[2];

  act(() => (third.props.onPress as () => void)());

  const [images, index] = mockOpen.mock.calls.at(-1) as [{ uri: string }[], number];
  expect(images.map((image) => image.uri)).toEqual([
    privateMedia('one').url,
    privateMedia('three').url,
  ]);
  expect(index).toBe(1);
  act(() => tree.unmount());
});
