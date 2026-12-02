import TestRenderer, { act } from 'react-test-renderer';

import PostAttachmentsRow from '../PostAttachmentsRow';

/**
 * Which FORM a media cell takes in the attachments row.
 *
 * The row used to answer this from a hand-maintained list of item types that
 * disqualify the hero form (`poll`, `article`, `nested`, `link`). Three types
 * the row already renders were missing from it — `event`, `room`, `podcast` —
 * and any type added later would have been missing too. Paired with a card that
 * only received a width in the hero branch, that is what left a video beside a
 * link preview at ZERO WIDTH on native.
 *
 * So the property under test is deliberately stated over EVERY companion the row
 * can render, not over the four that were listed: a media cell is the hero only
 * when it is alone.
 */
const captured: { hasSingleMedia?: boolean; type?: string }[] = [];
const renderOrder: string[] = [];

jest.mock('../Attachments', () => ({
  PostAttachmentMedia: (props: { hasSingleMedia?: boolean; type?: string }) => {
    captured.push(props);
    renderOrder.push('media');
    return null;
  },
  PostAttachmentArticle: () => null,
  PostAttachmentLink: () => {
    renderOrder.push('link');
    return null;
  },
  PostAttachmentExternalEmbed: () => null,
  PostAttachmentPoll: () => null,
  PostAttachmentNested: () => null,
  PostAttachmentEvent: () => null,
  PostAttachmentRoom: () => null,
}));

jest.mock('@/components/Podcast/PostPodcastAttachment.bloom', () => {
  // `PostPodcastAttachment`: the migrated module's view(s); each mocked component is drawn as the view's node.
  // The language is read when a view is drawn, not here: a factory runs mid-import.
  const mod = (() => ({
    PostPodcastAttachment: () => null,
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
jest.mock('@/components/Post/JobCard', () => ({ __esModule: true, default: () => null }));
jest.mock('@oxy.so/bloom/screen', () => ({ useScreenVisible: () => true }));
jest.mock('@/lib/oxyServices', () => ({
  oxyServices: { assets: { renderUrl: (id: string) => `https://cdn/${id}` } },
}));
jest.mock('expo-router', () => ({ useRouter: () => ({ push: jest.fn() }) }));
jest.mock('@oxy.so/bloom/zoomable-media-gallery', () => ({ ZoomableMediaGallery: () => null }));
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

const video = [{ id: 'm1', type: 'video' as const, url: 'https://cdn/m1.mp4' }];

function formOfVideo(props: Record<string, unknown>): boolean | undefined {
  captured.length = 0;
  act(() => {
    TestRenderer.create(<PostAttachmentsRow postId="post-1" media={video} {...props} />);
  });
  return captured.find((p) => p.type === 'video')?.hasSingleMedia;
}

describe('a media cell is the hero form only when it is alone in the row', () => {
  it('is the hero when the video is the only attachment', () => {
    expect(formOfVideo({})).toBe(true);
  });

  // A quoted post renders BELOW the row, not in it, so it leaves the video alone
  // in the row.
  it('is still the hero beside a quoted post', () => {
    expect(formOfVideo({ nestedPost: { id: 'q1' }, nestingDepth: 0 })).toBe(true);
  });

  it.each([
    // The old list's names (minus the quoted post, which left the row).
    ['a Clarity document', { documents: [{ canonicalUrl: 'https://example.com' }] }],
    ['a poll', { pollId: 'poll-1' }],
    ['an article', { article: { title: 'Title' } }],
    // The three it did NOT, which is the point: these failed before the fix.
    ['an event', { event: { name: 'Launch' } }],
    ['a room', { room: { roomId: 'room-1' } }],
    ['a podcast', { podcast: { syraPodcastId: 'pod-1' } }],
    // And a second media item.
    [
      'another image',
      { media: [...video, { id: 'm2', type: 'image', url: 'https://cdn/m2.jpg' }] },
    ],
  ])('yields the row form beside %s', (_label, props) => {
    expect(formOfVideo(props)).toBe(false);
  });
});

it('renders link previews after the media and other attachments', () => {
  renderOrder.length = 0;
  const props: Record<string, unknown> = {
    documents: [{ canonicalUrl: 'https://example.com' }],
    attachments: [{ type: 'media', id: 'm1', mediaType: 'video' }],
  };
  act(() => {
    TestRenderer.create(<PostAttachmentsRow postId="post-1" media={video} {...props} />);
  });
  expect(renderOrder).toEqual(['media', 'link']);
});
