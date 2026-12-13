import { describe, expect, it } from 'bun:test';
import { watchTabOfSegment } from '@mention/shared-types/film';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  mapWatchTabOg,
  WATCH_OG_IMAGE,
  watchPageLanguage,
  watchTabContent,
} from '../../../services/webshell/watchPages';

describe('Mention Watch pages', () => {
  const entries = [
    { url: 'https://mention.org/watch/pendatang', name: 'Pendatang', image: 'https://cdn/p.jpg' },
  ];

  it('is indexed at its own canonical, with its list as an ItemList', () => {
    const og = mapWatchTabOg('films', entries);
    expect(og.url).toMatch(/\/watch\/films$/);
    expect(og.robots).toBe('index,follow');
    expect(og.omitCanonical).toBeUndefined();
    const graph = og.jsonLd?.['@graph'] as Record<string, unknown>[];
    const list = graph.find((node) => node['@type'] === 'ItemList');
    expect(list?.itemListElement).toEqual([
      {
        '@type': 'ListItem',
        position: 1,
        url: 'https://mention.org/watch/pendatang',
        name: 'Pendatang',
        image: 'https://cdn/p.jpg',
      },
    ]);
    expect(watchTabContent('films', entries)).toContain('href="/watch/pendatang"');
  });

  it('names each tab by its English slug and sends a Spanish alias to it', () => {
    expect(watchTabOfSegment('films')).toEqual({ tab: 'films', canonical: true });
    expect(watchTabOfSegment('peliculas')).toEqual({ tab: 'films', canonical: false });
    expect(watchTabOfSegment('documentales')).toEqual({ tab: 'documentaries', canonical: false });
    expect(watchTabOfSegment('pendatang')).toBeUndefined();
  });

  it('unfurls every page with Watch’s own 1200×630 image, its alt in the reader’s language', () => {
    for (const tab of ['all', 'films', 'documentaries', 'series', 'videos', 'clips'] as const) {
      const og = mapWatchTabOg(tab, entries, watchPageLanguage(['es-ES', 'en']));
      expect(og.image).toMatch(/\/watch-og\.png$/);
      expect([og.imageWidth, og.imageHeight, og.imageType]).toEqual([1200, 630, 'image/png']);
      expect(og.imageAlt).toContain('palomitas');
    }
    expect(mapWatchTabOg('all', [], watchPageLanguage(['ca'])).imageAlt).toContain('crispetes');
    expect(mapWatchTabOg('all', [], watchPageLanguage(['xx'])).imageAlt).toContain('popcorn');
    // The file served at that path is the size the card says.
    const png = readFileSync(
      resolve(__dirname, `../../../../../frontend/public${WATCH_OG_IMAGE.path}`),
    );
    expect([png.readUInt32BE(16), png.readUInt32BE(20)]).toEqual([1200, 630]);
  });
});
