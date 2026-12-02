import TestRenderer, { act } from 'react-test-renderer';

import { WEB_BASE_URL } from '@/config';

/**
 * YouTube refuses an embed whose request carries no `Referer`, answering error
 * 153 — `ERROR_CODE_EMBEDDER_IDENTITY_MISSING_REFERRER`. Reproduced directly
 * against `youtube-nocookie.com`: the same embed URL fetched without a referrer
 * returns that error code, and returns none when `https://mention.earth/` is
 * sent.
 *
 * A native WebView handed a bare `{ uri }` sends no referrer at all, so every
 * YouTube embed in the feed failed on device. This pins the header onto the
 * source so removing it fails here rather than in the app.
 */

const capturedProps: Array<Record<string, unknown>> = [];

jest.mock('react-native-webview', () => ({
  WebView: (props: Record<string, unknown>) => {
    capturedProps.push(props);
    return null;
  },
}));

jest.mock('react-native-reanimated', () => {
  const { View } = jest.requireActual('react-native');
  // The rest of reanimated stays real: the poster (.bloom) loads the language, whose motion reads Easing.
  const actual = jest.requireActual('react-native-reanimated');
  return {
    ...actual,
    __esModule: true,
    default: { ...actual.default, View },
    measure: () => null,
    runOnJS: (fn: unknown) => fn,
    useAnimatedRef: () => ({ current: null }),
    useFrameCallback: () => ({ setActive: () => undefined }),
  };
});

jest.mock('expo-router', () => ({ useFocusEffect: () => undefined }));

jest.mock('react-native-safe-area-context', () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));

jest.mock('../ExternalEmbedPoster.bloom', () => {
  // `ExternalEmbedPoster`: the migrated module's view(s); each mocked component is drawn as the view's node.
  // The language is read when a view is drawn, not here: a factory runs mid-import.
  const mod = (() => ({ ExternalEmbedPoster: () => null }))() as Record<string, unknown>;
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
  return { ...mod, ExternalEmbedPoster: asView(mod.ExternalEmbedPoster) };
});

import { ExternalEmbedPlayer } from '../ExternalEmbedPlayer';

const YOUTUBE_PARAMS = {
  type: 'youtube_video' as const,
  source: 'youtube' as const,
  playerUri: 'https://www.youtube-nocookie.com/embed/dQw4w9WgXcQ?start=0&autoplay=1',
};

function renderPlayer(params: typeof YOUTUBE_PARAMS) {
  capturedProps.length = 0;
  act(() => {
    TestRenderer.create(
      <ExternalEmbedPlayer
        params={params}
        active
        onPressPlay={() => undefined}
        onDeactivate={() => undefined}
      />,
    );
  });
  return capturedProps[0];
}

describe('native embed player identifies its embedder', () => {
  it('sends a Referer with the YouTube embed request', () => {
    const props = renderPlayer(YOUTUBE_PARAMS);
    const source = props?.source as { uri: string; headers?: Record<string, string> };

    expect(source.uri).toBe(YOUTUBE_PARAMS.playerUri);
    expect(source.headers?.Referer).toBe(`${WEB_BASE_URL}/`);
  });

  it('sends it for every provider, not only YouTube', () => {
    // The referrer requirement is not YouTube-specific, and the player is one
    // component: a provider-conditional header would be a second code path that
    // only the conditioned provider ever exercises.
    const props = renderPlayer({
      ...YOUTUBE_PARAMS,
      type: 'spotify_song' as never,
      source: 'spotify' as never,
      playerUri: 'https://open.spotify.com/embed/track/abc',
    });
    const source = props?.source as { uri: string; headers?: Record<string, string> };

    expect(source.headers?.Referer).toBe(`${WEB_BASE_URL}/`);
  });
});
