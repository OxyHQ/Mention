import { describe, expect, it } from 'bun:test';
import { postTextHasLink } from '../../utils/postSearchMetadata';

describe('postTextHasLink', () => {
  it('checks every localized variant without treating arbitrary text as a link', () => {
    expect(
      postTextHasLink([{ text: 'sin enlace' }, { text: 'See https://example.com/docs' }]),
    ).toBe(true);
    expect(postTextHasLink([{ text: 'Node.js and index.html are files' }])).toBe(false);
    expect(postTextHasLink(undefined)).toBe(false);
  });

  it('counts a bare domain with a real TLD, as the body draws it, and never an email or a handle', () => {
    expect(postTextHasLink([{ text: '…Ya disponible en mention.org.' }])).toBe(true);
    expect(postTextHasLink([{ text: 'someone@mention.org @alice@mastodon.social' }])).toBe(false);
  });
});
