import { Platform } from 'react-native';
import TestRenderer, { act } from 'react-test-renderer';

import PostAttachmentsRow from '../PostAttachmentsRow';

/**
 * Which file a video cell plays.
 *
 * The uploaded original is whatever the author had — an Instagram reel arrives
 * as VP9, which an iPhone cannot decode, so the cell showed its poster and never
 * played. Oxy's HLS ladder is an H.264 transcode every browser decodes, so the
 * cell plays the ladder when the server has one and keeps the original as the
 * one-shot fallback — on web as on native.
 */
const captured: { type?: string; src?: string; fallbackSrc?: string }[] = [];

jest.mock('../Attachments', () => ({
  PostAttachmentMedia: (props: { type?: string; src?: string; fallbackSrc?: string }) => {
    captured.push(props);
    return null;
  },
  PostAttachmentArticle: () => null,
  PostAttachmentLink: () => null,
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

const ORIGINAL = 'https://cloud.oxy.so/m1';
const LADDER = 'https://cloud.oxy.so/m1?variant=hls_master';

function videoCell(media: { id: string; type: 'video'; url: string; hlsUrl?: string }) {
  captured.length = 0;
  act(() => {
    TestRenderer.create(<PostAttachmentsRow postId="post-1" media={[media]} />);
  });
  return captured.find((p) => p.type === 'video');
}

describe.each(['web', 'ios', 'android'] as const)('a video cell on %s', (os) => {
  const originalOs = Platform.OS;
  beforeAll(() => {
    Object.defineProperty(Platform, 'OS', { configurable: true, get: () => os });
  });
  afterAll(() => {
    Object.defineProperty(Platform, 'OS', { configurable: true, get: () => originalOs });
  });

  it('plays the H.264 ladder and keeps the original as the fallback', () => {
    const cell = videoCell({ id: 'm1', type: 'video', url: ORIGINAL, hlsUrl: LADDER });
    expect(cell?.src).toBe(LADDER);
    expect(cell?.fallbackSrc).toBe(ORIGINAL);
  });

  it('plays the original, with nothing to fall back to, when there is no ladder yet', () => {
    const cell = videoCell({ id: 'm1', type: 'video', url: ORIGINAL });
    expect(cell?.src).toBe(ORIGINAL);
    expect(cell?.fallbackSrc).toBeUndefined();
  });
});
