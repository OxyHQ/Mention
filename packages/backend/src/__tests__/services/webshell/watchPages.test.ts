import { describe, expect, it } from 'bun:test';
import { watchTabOfSegment } from '@mention/shared-types/film';
import { mapWatchTabOg, watchTabContent } from '../../../services/webshell/watchPages';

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
});
