import { describe, expect, it } from 'bun:test';
import { MENTION_OFFICIAL_PROFILE_URLS, siteStructuredData } from '../src/seo';

function graph(origin: string): Record<string, unknown>[] {
  return siteStructuredData({ origin, name: 'Mention' })['@graph'] as Record<string, unknown>[];
}

describe('siteStructuredData', () => {
  it('names Mention’s official profiles on its own origins only, in one Organization', () => {
    for (const origin of ['https://mention.org', 'https://mention.earth']) {
      const organizations = graph(origin).filter((entity) => entity['@type'] === 'Organization');
      expect(organizations).toHaveLength(1);
      expect(organizations[0].sameAs).toEqual(MENTION_OFFICIAL_PROFILE_URLS);
      expect(graph(origin).filter((entity) => entity['@type'] === 'WebSite')).toHaveLength(1);
    }
    expect(graph('https://social.example')[0]).not.toHaveProperty('sameAs');
  });
});
