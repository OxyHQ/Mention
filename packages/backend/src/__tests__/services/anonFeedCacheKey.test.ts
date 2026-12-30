import { describe, expect, it } from 'bun:test';

/**
 * The anonymous feed cache key.
 *
 * An anonymous page is SHARED across every logged-out reader, so the key has to
 * name every input that can change what was built. Anything that varies the
 * response but not the key collapses distinct pages onto one entry, and the
 * failure is invisible: the cache returns a valid-looking feed built for
 * somebody else.
 *
 * Languages joined that list when `loadViewerFeedContext` started resolving an
 * anonymous reader's languages from their request. Without them in the key, a
 * Spanish reader is served the German reader's page — the exact bug the language
 * work exists to fix, reintroduced one layer above the queries.
 */

import { anonFeedCache } from '../../services/feed/anonFeedCache';

const base = { namespace: 'mtn', type: 'for_you', limit: 30 } as const;

describe('anonFeedCache.buildKey', () => {
  it('separates a reader-language list (`?langs=`) and keeps the old key without one', () => {
    const plain = anonFeedCache.buildKey({ ...base, languages: ['en'] });
    expect(anonFeedCache.buildKey({ ...base, languages: ['en'], readerLanguages: [] })).toBe(plain);
    const spanish = anonFeedCache.buildKey({ ...base, languages: ['en'], readerLanguages: ['es'] });
    const french = anonFeedCache.buildKey({ ...base, languages: ['en'], readerLanguages: ['fr'] });
    expect(spanish).not.toBe(plain);
    expect(spanish).not.toBe(french);
  });

  it('gives two different language sets two different keys', () => {
    expect(anonFeedCache.buildKey({ ...base, languages: ['es'] })).not.toBe(
      anonFeedCache.buildKey({ ...base, languages: ['de'] }),
    );
  });

  it('separates a declared reader from an undeclared one', () => {
    expect(anonFeedCache.buildKey({ ...base, languages: ['es'] })).not.toBe(
      anonFeedCache.buildKey({ ...base, languages: [] }),
    );
    expect(anonFeedCache.buildKey({ ...base, languages: [] })).toBe(anonFeedCache.buildKey(base));
  });

  it('separates readers who prefer different translations of the same post', () => {
    expect(anonFeedCache.buildKey({ ...base, languages: ['es', 'en'] })).not.toBe(
      anonFeedCache.buildKey({ ...base, languages: ['en', 'es'] }),
    );
    expect(anonFeedCache.buildKey({ ...base, languages: ['es-MX'] })).not.toBe(
      anonFeedCache.buildKey({ ...base, languages: ['es-ES'] }),
    );
  });

  /**
   * The pre-existing dimensions, re-asserted alongside the new one — a key that
   * separated languages but stopped separating cursors would pass every test
   * above and still serve page 3 to a reader asking for page 1.
   */
  it('still separates descriptor, limit and cursor', () => {
    const key = anonFeedCache.buildKey({ ...base, languages: ['es'] });
    expect(anonFeedCache.buildKey({ ...base, type: 'explore', languages: ['es'] })).not.toBe(key);
    expect(anonFeedCache.buildKey({ ...base, limit: 50, languages: ['es'] })).not.toBe(key);
    expect(anonFeedCache.buildKey({ ...base, cursor: 'c1', languages: ['es'] })).not.toBe(key);
  });
});
