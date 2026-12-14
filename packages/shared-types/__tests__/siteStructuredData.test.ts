import { describe, expect, it } from 'bun:test';
import { MENTION_OFFICIAL_PROFILE_URLS, siteStructuredData } from '../src/seo';

function graph(origin: string): Record<string, unknown>[] {
  return siteStructuredData({ origin, name: 'Mention' })['@graph'] as Record<string, unknown>[];
}

describe('siteStructuredData', () => {
  it('names Oxy, Mention and the Android app on Mention’s own origins only', () => {
    for (const origin of ['https://mention.org', 'https://mention.earth']) {
      expect(graph(origin).map((entity) => entity['@type'])).toEqual([
        'Organization',
        ['Organization', 'Brand'],
        'WebSite',
        'WebApplication',
        'MobileApplication',
      ]);
      const [oxy, mention] = graph(origin);
      // The entity every Oxy site states, exactly.
      expect(oxy).toEqual({
        '@type': 'Organization',
        '@id': 'https://oxy.so/#organization',
        name: 'Oxy',
        legalName: 'Oxy Platforms, Inc.',
        url: 'https://oxy.so/',
      });
      expect(mention.parentOrganization).toEqual({ '@id': oxy['@id'] });
      expect(mention.sameAs).toEqual(MENTION_OFFICIAL_PROFILE_URLS);
      expect(mention.sameAs).not.toContain(`${origin}/@mention`);
    }
    const other = graph('https://social.example');
    expect(other.map((entity) => entity['@type'])).toEqual([
      'Organization',
      'WebSite',
      'WebApplication',
    ]);
    expect(other[0]).not.toHaveProperty('sameAs');
  });
});
