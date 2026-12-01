/**
 * The composer's attachment thumbnail, and the kind that picks it.
 *
 * A GIF from the picker is a looping muted mp4 (`/gifs/use` returns the mp4's
 * file id). Thumbnailed by an `Image`, it showed an empty box after "GIF
 * attached" — an image element cannot decode an mp4.
 */

import { Image } from 'react-native';
import TestRenderer, { act } from 'react-test-renderer';
import { ComposeMediaPreview } from '../ComposeMediaPreview.bloom';
import { toComposerMediaType } from '@/utils/composeUtils';
import { toElement } from '@oxy.so/bloom-language/core';

jest.mock('@/components/Compose/VideoPreview.bloom', () => {
  // `VideoPreview`: the migrated module's view(s); each mocked component is drawn as the view's node.
  // The language is read when a view is drawn, not here: a factory runs mid-import.
  const mod = (() => {
    const { createElement } = jest.requireActual<typeof import('react')>('react');
    const { View: MockView } = jest.requireActual<typeof import('react-native')>('react-native');
    return {
      VideoPreview: (props: { src: string }) =>
        createElement(MockView, { testID: 'video-preview', ...props }),
    };
  })() as Record<string, unknown>;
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
  return { ...mod, VideoPreview: asView(mod.VideoPreview) };
});

function render(type: 'image' | 'video' | 'gif') {
  let renderer: TestRenderer.ReactTestRenderer | undefined;
  act(() => {
    renderer = TestRenderer.create(
      toElement(
        ComposeMediaPreview({
          type,
          uri: 'https://cloud.oxy.so/file-1',
          imageStyle: { width: 10 },
        }),
      ),
    );
  });
  if (!renderer) throw new Error('preview did not render');
  return renderer.root;
}

describe('ComposeMediaPreview', () => {
  it('plays a picker GIF as a video, like the feed does', () => {
    const root = render('gif');

    expect(root.findByProps({ testID: 'video-preview' }).props.src).toBe(
      'https://cloud.oxy.so/file-1',
    );
    expect(root.findAllByType(Image)).toHaveLength(0);
  });

  it('plays a video as a video', () => {
    expect(render('video').findAllByProps({ testID: 'video-preview' })).not.toHaveLength(0);
  });

  it('shows an image as an image', () => {
    const root = render('image');

    expect(root.findByType(Image).props.source).toEqual({ uri: 'https://cloud.oxy.so/file-1' });
    expect(root.findAllByProps({ testID: 'video-preview' })).toHaveLength(0);
  });
});

describe('toComposerMediaType', () => {
  it("gives `gif` only to a caller that says so — the picker's mp4", () => {
    expect(toComposerMediaType('gif')).toBe('gif');
    expect(toComposerMediaType('GIF')).toBe('gif');
  });

  it('keeps an uploaded image/gif file an image, which an Image animates and a video cannot play', () => {
    expect(toComposerMediaType('image', 'image/gif')).toBe('image');
    expect(toComposerMediaType(undefined, 'image/gif')).toBe('image');
  });

  it('types videos by kind or mime and everything else as an image', () => {
    expect(toComposerMediaType('video')).toBe('video');
    expect(toComposerMediaType('image', 'video/quicktime')).toBe('video');
    expect(toComposerMediaType(undefined, undefined)).toBe('image');
  });
});
