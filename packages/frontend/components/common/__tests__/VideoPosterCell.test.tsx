import type React from 'react';
import { StyleSheet, type StyleProp, type TextStyle, type ViewStyle } from 'react-native';
import TestRenderer, { act } from 'react-test-renderer';
import { Image } from 'expo-image';
import { RiFilmLine } from '@oxy.so/bloom/icons/RiFilmLine';
import VideoPosterCell from '../VideoPosterCell';
// The subject draws language text, whose Painted leaf reads Bloom's theme from the app's provider.
import { BloomThemeProvider } from '@oxy.so/bloom/theme';

/**
 * The metadata row is the only place in the app where a play count and a
 * duration are rendered from two sources that disagree about how they spell
 * "zero", so the states are pinned individually rather than sampled.
 */
async function render(props: React.ComponentProps<typeof VideoPosterCell>) {
  let renderer!: TestRenderer.ReactTestRenderer;
  await act(async () => {
    renderer = TestRenderer.create(
      <BloomThemeProvider fonts={false}>{<VideoPosterCell {...props} />}</BloomThemeProvider>,
    );
  });
  return renderer;
}

/** Teardown is a React update like any other, so it needs the same act wrapper. */
function unmount(...renderers: TestRenderer.ReactTestRenderer[]) {
  act(() => {
    renderers.forEach((renderer) => renderer.unmount());
  });
}

function hostNodes(renderer: TestRenderer.ReactTestRenderer, type: 'Text' | 'View') {
  // Compared as a string because `ElementType`'s own string branch enumerates
  // DOM intrinsics, which react-native's host names are not part of. A component
  // stringifies to its source, so it can never collide with a host name.
  return renderer.root.findAll((node) => String(node.type) === type, { deep: true });
}

/** The strings the cell paints as labels: its metadata texts, under their shadow. */
function labels(renderer: TestRenderer.ReactTestRenderer): string[] {
  return hostNodes(renderer, 'Text')
    .filter(
      (node) =>
        StyleSheet.flatten((node.props as { style?: StyleProp<TextStyle> }).style)
          ?.textShadowColor !== undefined,
    )
    .flatMap((node) => node.children.filter((child): child is string => typeof child === 'string'));
}

/** Bloom glyphs by export name — `test-support/bloomIcons.js` sets `displayName`. */
function iconNames(renderer: TestRenderer.ReactTestRenderer): string[] {
  return renderer.root
    .findAll(
      (node) =>
        typeof node.type === 'function' &&
        /^Ri[A-Z]/.test(String((node.type as React.FC).displayName)),
    )
    .map((node) => String((node.type as React.FC).displayName));
}

const BASE = { posterUri: 'https://cdn.example/poster.jpg', size: 120, placeholderColor: '#888' };

beforeAll(() => {
  (
    globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT?: boolean }
  ).IS_REACT_ACT_ENVIRONMENT = true;
});

describe('VideoPosterCell metadata row', () => {
  it('renders the compact count and the duration when both are present', async () => {
    const renderer = await render({ ...BASE, views: 1234, durationSec: 42 });
    expect(labels(renderer)).toEqual(['1.2K', '0:42']);
    unmount(renderer);
  });

  it('renders the count alone when the item carries no duration', async () => {
    const renderer = await render({ ...BASE, views: 1234 });
    expect(labels(renderer)).toEqual(['1.2K']);
    unmount(renderer);
  });

  it('renders the duration alone when the post has no views', async () => {
    const renderer = await render({ ...BASE, views: 0, durationSec: 42 });
    expect(labels(renderer)).toEqual(['0:42']);
    unmount(renderer);
  });

  it('renders neither when the post has no views and the item no duration', async () => {
    const renderer = await render(BASE);
    expect(labels(renderer)).toEqual([]);
    unmount(renderer);
  });

  /**
   * `0:00` claims a length the clip does not have, so a zero duration is absent
   * rather than formatted. `readMediaDurationSec` already rejects `<= 0` on
   * every path into this component today — this pins the component's OWN guard,
   * which is what the next caller will actually be relying on.
   */
  it('treats a 0 duration as absent, never rendering 0:00', async () => {
    const zero = await render({ ...BASE, views: 12, durationSec: 0 });
    const absent = await render({ ...BASE, views: 12 });

    expect(labels(zero)).toEqual(labels(absent));
    expect(labels(zero)).not.toContain('0:00');

    unmount(zero, absent);
  });

  /**
   * The most valuable assertion in this file. `views_count` is a numeric SQLite
   * column and `db/schema.ts` reads it back as `row.views_count ?? null`, so a
   * zero-view post arrives as `0` on native but as `null` on web, where
   * `db/memoryStore.ts` hands the server object back by reference. A `!== null`
   * predicate would print "0" under every video on iOS/Android and nothing at
   * all on web, and no single-platform test run would show it.
   */
  it('treats 0, null and undefined views identically', async () => {
    const zero = await render({ ...BASE, views: 0, durationSec: 42 });
    const nulled = await render({ ...BASE, views: null, durationSec: 42 });
    const absent = await render({ ...BASE, durationSec: 42 });

    expect(labels(zero)).toEqual(labels(nulled));
    expect(labels(nulled)).toEqual(labels(absent));
    expect(iconNames(zero)).toEqual(iconNames(nulled));

    unmount(zero, nulled, absent);
  });

  /**
   * Regression guard for the two affordances this row replaced — a centered
   * `play-circle` on the media grid and a corner `play` chip on the videos grid.
   * A second glyph reads badly on a ~120px cell, which is why they were removed;
   * zero glyphs would leave a video cell with no video marker at all.
   */
  it('paints exactly one play glyph, in both scrim modes', async () => {
    const scrimmed = await render({ ...BASE, scrim: true, views: 12, durationSec: 5 });
    const plain = await render({ ...BASE, views: 12, durationSec: 5 });

    expect(iconNames(scrimmed)).toEqual(['RiPlayFill']);
    expect(iconNames(plain)).toEqual(['RiPlayFill']);

    unmount(scrimmed, plain);
  });

  it('adds exactly one view for the scrim and nothing else', async () => {
    const scrimmed = await render({ ...BASE, scrim: true, views: 12, durationSec: 5 });
    const plain = await render({ ...BASE, views: 12, durationSec: 5 });

    expect(hostNodes(scrimmed, 'View')).toHaveLength(hostNodes(plain, 'View').length + 1);
    expect(labels(scrimmed)).toEqual(labels(plain));

    unmount(scrimmed, plain);
  });

  it("keeps the metadata row out of the grid cell's tap target", async () => {
    const renderer = await render({ ...BASE, views: 12, durationSec: 5 });
    // The language writes hit testing as the style's `pointerEvents`.
    const row = hostNodes(renderer, 'View').find(
      (node) =>
        StyleSheet.flatten((node.props as { style?: StyleProp<ViewStyle> }).style)
          ?.pointerEvents === 'none',
    );
    // Both grids wrap this cell in a TouchableOpacity, so an overlay that
    // accepted touches would eat the tap along the bottom strip.
    expect(row).toBeDefined();
    unmount(renderer);
  });
});

describe('VideoPosterCell poster fallback', () => {
  it('falls back to the placeholder icon when the poster fails to load', async () => {
    const renderer = await render(BASE);
    expect(renderer.root.findAllByType(Image)).toHaveLength(1);

    await act(async () => {
      renderer.root.findByType(Image).props.onError();
    });

    expect(renderer.root.findAllByType(Image)).toHaveLength(0);
    expect(renderer.root.findAllByType(RiFilmLine)).toHaveLength(1);
    unmount(renderer);
  });

  /**
   * The failure is per-URI. It is cleared during render rather than in an
   * effect, so a recycled cell never commits one frame of the previous poster's
   * placeholder before recovering.
   */
  it('clears the failure when a new poster URI arrives', async () => {
    const renderer = await render(BASE);
    await act(async () => {
      renderer.root.findByType(Image).props.onError();
    });
    expect(renderer.root.findAllByType(Image)).toHaveLength(0);

    await act(async () => {
      renderer.update(
        <BloomThemeProvider fonts={false}>
          {<VideoPosterCell {...BASE} posterUri="https://cdn.example/other.jpg" />}
        </BloomThemeProvider>,
      );
    });

    expect(renderer.root.findAllByType(Image)).toHaveLength(1);
    expect(renderer.root.findAllByType(RiFilmLine)).toHaveLength(0);
    unmount(renderer);
  });
});

describe('VideoPosterCell poster', () => {
  const LANDSCAPE_CELL = { ...BASE, size: 320, height: 180 };

  async function load(renderer: TestRenderer.ReactTestRenderer, width: number, height: number) {
    await act(async () => {
      renderer.root.findByType(Image).props.onLoad({ source: { width, height } });
    });
  }

  const fits = (renderer: TestRenderer.ReactTestRenderer) =>
    renderer.root
      .findAllByType(Image)
      .map((node) => [node.props.contentFit, node.props.blurRadius !== undefined]);

  it('shows a vertical video whole in a landscape cell, over its blurred poster', async () => {
    const renderer = await render({ ...LANDSCAPE_CELL, aspectRatio: 9 / 16 });
    await load(renderer, 144, 256);

    expect(fits(renderer)).toEqual([
      ['cover', true],
      ['contain', false],
    ]);
    unmount(renderer);
  });

  it('just fills a landscape cell with a video of its shape', async () => {
    const renderer = await render({ ...LANDSCAPE_CELL, aspectRatio: 16 / 9 });
    await load(renderer, 320, 180);

    expect(fits(renderer)).toEqual([['cover', false]]);
    unmount(renderer);
  });

  it('always fills a square cell, with no second image', async () => {
    const renderer = await render({ ...BASE, aspectRatio: 9 / 16 });

    expect(fits(renderer)).toEqual([['cover', false]]);
    unmount(renderer);
  });

  it('drops the blurred copy along with a poster that fails', async () => {
    const renderer = await render({ ...LANDSCAPE_CELL, aspectRatio: 9 / 16 });
    await load(renderer, 144, 256);
    await act(async () => {
      renderer.root
        .findAllByType(Image)
        .find((node) => node.props.blurRadius === undefined)
        ?.props.onError();
    });

    expect(renderer.root.findAllByType(Image)).toHaveLength(0);
    expect(renderer.root.findAllByType(RiFilmLine)).toHaveLength(1);
    unmount(renderer);
  });
});
