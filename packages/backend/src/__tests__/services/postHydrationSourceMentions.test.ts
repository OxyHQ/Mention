import { describe, expect, it } from 'bun:test';
import { toPostText } from '@mention/shared-types/textEntities';
import {
  pointSourceMentionFacets,
  pointSourceMentions,
  resolveMentionText,
} from '../../services/posts/postHydration/mentions';

/**
 * An imported mention of an account Mention does not hold is stored as a link to
 * its source profile; the API serves it pointed at the handle that link names, so
 * a reader opens `/@user@domain`, never `/mention?uri=`.
 */

/** The body of mention.org/p/01a27286-5e09-7ae8-abcf-813b50713e15, as stored. */
const STORED =
  'This is awesome. Your Grok [@@bots@x.com](https://x.com/bots) are now available directly in your Tesla.';

describe('source-profile mentions in a served body', () => {
  it('serves @bots@x.com pointed at its handle (the reported post)', async () => {
    const served = await resolveMentionText(STORED, [], new Map());
    expect(served).toBe(
      'This is awesome. Your Grok [@@bots@x.com](bots@x.com) are now available directly in your Tesla.',
    );
    const { text, facets } = toPostText(served);
    expect(facets).toEqual([{ type: 'mention', start: 27, end: 38, handle: 'bots@x.com' }]);
    expect(text.slice(27, 38)).toBe('@bots@x.com');
  });

  it('points the facets built from the stored body the same way', () => {
    const { text, facets } = toPostText(STORED);
    expect(facets).toEqual([{ type: 'mention', start: 27, end: 38, url: 'https://x.com/bots' }]);
    expect(pointSourceMentionFacets(text, facets)).toEqual([
      { type: 'mention', start: 27, end: 38, handle: 'bots@x.com' },
    ]);
  });

  it('points every mention of a body, and only source-profile ones', () => {
    expect(
      pointSourceMentions(
        '[@@ana@social.example](https://social.example/@ana) and [@Nate](nate) and [@@alice.bsky.social](https://bsky.app/profile/did:plc:abc)',
      ),
    ).toBe(
      '[@@ana@social.example](ana@social.example) and [@Nate](nate) and [@@alice.bsky.social](alice@bsky.social)',
    );
  });

  it('leaves a link that names no handle as it is', () => {
    const body = 'hi [@Some Group](https://host.example/users/1)';
    expect(pointSourceMentions(body)).toBe(body);
    const { text, facets } = toPostText(body);
    expect(pointSourceMentionFacets(text, facets)).toEqual(facets);
  });

  it('leaves a body with no source-profile mention untouched', () => {
    const body = 'see https://x.com/bots and [@Nate](nate)';
    expect(pointSourceMentions(body)).toBe(body);
  });
});
