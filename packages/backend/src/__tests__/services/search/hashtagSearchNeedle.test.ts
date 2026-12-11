import { describe, expect, it } from 'vitest';

import {
  HASHTAG_QUERY_MAX_LENGTH,
  hashtagSearchNeedle,
} from '../../../services/search/hashtagSearch';

describe('hashtagSearchNeedle', () => {
  it('searches a typed #tag as the stored tag reads, without its #', () => {
    // `#art` matched only the tags that contain a `#` (the glued ones), never `art` itself.
    expect(hashtagSearchNeedle('#art')).toBe('art');
    expect(hashtagSearchNeedle('  ##Art ')).toBe('art');
    expect(hashtagSearchNeedle('art')).toBe('art');
  });

  it('names nothing for a # alone, and keeps the length cap', () => {
    expect(hashtagSearchNeedle('#')).toBe('');
    expect(hashtagSearchNeedle(`#${'a'.repeat(100)}`)).toHaveLength(HASHTAG_QUERY_MAX_LENGTH);
  });
});
