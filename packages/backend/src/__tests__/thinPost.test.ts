import { describe, expect, it } from 'vitest';
import { isThinRemotePost, replyCount, type SearchPost } from '../services/webshell/indexability';

function post(overrides: Partial<SearchPost> = {}): SearchPost {
  return {
    hashtags: [],
    postClassification: {},
    metadata: {},
    federation: {},
    bodies: ['one two three four five six seven eight nine ten eleven'],
    titles: [],
    alts: [],
    ...overrides,
  } as SearchPost;
}

describe('isThinRemotePost', () => {
  it('is thin below twelve words and not at twelve', () => {
    expect(isThinRemotePost(post(), 0)).toBe(true);
    expect(
      isThinRemotePost(
        post({ bodies: ['one two three four five six seven eight nine ten eleven twelve'] }),
        0,
      ),
    ).toBe(false);
  });

  it('is never thin with media, alt text or not', () => {
    expect(isThinRemotePost(post({ alts: [null] }), 0)).toBe(false);
    expect(isThinRemotePost(post({ alts: ['a cat'] }), 0)).toBe(false);
  });

  it('is never thin with replies, from Mention or from the origin', () => {
    expect(isThinRemotePost(post(), replyCount(1, null))).toBe(false);
    expect(isThinRemotePost(post(), replyCount(0, 67))).toBe(false);
    expect(isThinRemotePost(post(), replyCount(0, 0))).toBe(true);
  });
});

describe('replyCount', () => {
  it('is the larger of Mention and the origin', () => {
    expect(replyCount(3, 67)).toBe(67);
    expect(replyCount(5, 2)).toBe(5);
    expect(replyCount(undefined, undefined)).toBe(0);
  });
});
