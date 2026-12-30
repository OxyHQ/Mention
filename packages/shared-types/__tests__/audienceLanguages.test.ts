import { describe, expect, it } from 'bun:test';

import { audienceIsEveryone, normalizeAudienceLanguages } from '../src/language';

describe('normalizeAudienceLanguages', () => {
  it('reduces tags to base subtags, keeps zxx/und and drops repeats in order', () => {
    expect(normalizeAudienceLanguages(['es-ES', 'EN', 'es-419', 'zxx', 'und'])).toEqual({
      ok: true,
      languages: ['es', 'en', 'zxx', 'und'],
    });
  });

  it('refuses an empty list, a non-array and an invalid tag', () => {
    expect(normalizeAudienceLanguages([]).ok).toBe(false);
    expect(normalizeAudienceLanguages('es').ok).toBe(false);
    expect(normalizeAudienceLanguages(['es', 'not a tag']).ok).toBe(false);
    expect(
      normalizeAudienceLanguages(Array.from({ length: 11 }, (_, i) => `a${'bcdefghijk'[i]}`)).ok,
    ).toBe(false);
  });

  it('reads zxx and und as everyone', () => {
    expect(audienceIsEveryone(['es', 'zxx'])).toBe(true);
    expect(audienceIsEveryone(['und'])).toBe(true);
    expect(audienceIsEveryone(['es'])).toBe(false);
  });
});
