import { describe, expect, it } from 'vitest';
import {
  fitPostText,
  graphemeLength,
  MAX_POST_GRAPHEMES,
  type MentionTarget,
  renderPostText,
  toFacets,
} from '../../../connectors/atproto/outbound/richText';
import {
  isTid,
  newRecordKey,
  postRecordKey,
  tidFrom,
} from '../../../connectors/atproto/outbound/tid';

const DID = 'did:plc:abcdefghijklmnopqrstuvwx';

/** The text a facet covers, read back through its UTF-8 byte offsets. */
function covered(text: string, facet: { index: { byteStart: number; byteEnd: number } }): string {
  return Buffer.from(text).subarray(facet.index.byteStart, facet.index.byteEnd).toString();
}

describe('renderPostText + facets', () => {
  const mentions = new Map<string, MentionTarget>([
    ['u-bsky', { label: 'alice.bsky.social', did: DID }],
    ['u-plain', { label: 'bob@mastodon.social' }],
  ]);

  it('offsets every facet in UTF-8 bytes, past multi-byte text', () => {
    const rendered = renderPostText(
      'Olá 👋🏽 [mention:u-bsky] vê https://example.com/a?b=1. e #café',
      mentions,
    );
    expect(rendered.text).toBe('Olá 👋🏽 @alice.bsky.social vê https://example.com/a?b=1. e #café');
    const { facets } = fitPostText(rendered);
    expect(facets.map((facet) => covered(rendered.text, facet))).toEqual([
      '@alice.bsky.social',
      'https://example.com/a?b=1',
      '#café',
    ]);
    expect(facets[0].features[0]).toEqual({ $type: 'app.bsky.richtext.facet#mention', did: DID });
    expect(facets[1].features[0]).toEqual({
      $type: 'app.bsky.richtext.facet#link',
      uri: 'https://example.com/a?b=1',
    });
    expect(facets[2].features[0]).toEqual({ $type: 'app.bsky.richtext.facet#tag', tag: 'café' });
    // Bytes, not UTF-16 units: "Olá 👋🏽 " is 4 + 1 + 8 + 1 bytes in UTF-8.
    expect(facets[0].index.byteStart).toBe(Buffer.byteLength('Olá 👋🏽 '));
  });

  it('leaves a mention without a DID as plain text and drops one that resolves to nobody', () => {
    const rendered = renderPostText('hi [mention:u-plain] and [mention:gone]!', mentions);
    expect(rendered.text).toBe('hi @bob@mastodon.social and !');
    expect(rendered.spans).toEqual([]);
  });

  it('keeps a scheme-less www host as text, as the Note builder does', () => {
    expect(renderPostText('see www.example.com', mentions).spans).toEqual([]);
  });
});

describe('fitPostText', () => {
  const longBody = `${'word '.repeat(80)}#end`;

  it('publishes a body that fits as written', () => {
    const rendered = renderPostText('short #tag', new Map());
    expect(fitPostText(rendered)).toMatchObject({ text: 'short #tag', cut: false });
  });

  it('cuts a long body at a word, ends it with … and links back within 300 graphemes', () => {
    const url = 'https://mention.org/p/0193a7b2-0000-7000-8000-000000000001';
    const rendered = renderPostText(longBody, new Map());
    const fitted = fitPostText(rendered, { url });
    expect(fitted.cut).toBe(true);
    expect(graphemeLength(fitted.text)).toBeLessThanOrEqual(MAX_POST_GRAPHEMES);
    expect(fitted.text).toMatch(/word…\n\nmention\.org\/p\/0193a7b2-0000-7000-8000-000000000001$/);
    // The tag past the cut is gone; the link back is the only facet.
    expect(fitted.facets).toHaveLength(1);
    expect(covered(fitted.text, fitted.facets[0])).toBe(
      'mention.org/p/0193a7b2-0000-7000-8000-000000000001',
    );
    expect(fitted.facets[0].features[0]).toEqual({
      $type: 'app.bsky.richtext.facet#link',
      uri: url,
    });
  });

  it('adds the link back to a body that fits when one is asked for', () => {
    const rendered = renderPostText('a poll', new Map());
    const fitted = fitPostText(rendered, { url: 'https://mention.org/p/1' });
    expect(fitted).toMatchObject({ text: 'a poll\n\nmention.org/p/1', cut: false });
  });

  it('counts graphemes, not code units: 300 flags fit, 301 do not', () => {
    const flags = '🇪🇸'.repeat(MAX_POST_GRAPHEMES);
    expect(fitPostText(renderPostText(flags, new Map())).cut).toBe(false);
    const cut = fitPostText(renderPostText(`${flags}🇪🇸`, new Map()));
    expect(cut.cut).toBe(true);
    expect(graphemeLength(cut.text)).toBe(MAX_POST_GRAPHEMES);
  });

  it('turns spans into facets through UTF-8', () => {
    const [facet] = toFacets('é #x', [{ kind: 'tag', tag: 'x', start: 2, end: 4 }]);
    expect(facet.index).toEqual({ byteStart: 3, byteEnd: 5 });
  });
});

describe('record keys', () => {
  it('derives a post key from the post: the same post, the same key', () => {
    const at = new Date('2026-12-01T10:00:00.000Z');
    const key = postRecordKey('post-1', at);
    expect(isTid(key)).toBe(true);
    expect(postRecordKey('post-1', at)).toBe(key);
    expect(postRecordKey('post-2', at)).not.toBe(key);
  });

  it('sorts keys by time, so a backdated history post sorts where it was written', () => {
    const older = postRecordKey('a', new Date('2026-11-01T00:00:00Z'));
    const newer = postRecordKey('b', new Date('2026-12-01T00:00:00Z'));
    expect(older < newer).toBe(true);
    expect(isTid(newRecordKey())).toBe(true);
  });

  it('encodes 53 bits of time and 10 of clock id as 13 base32-sortable characters', () => {
    expect(tidFrom(0n, 0)).toBe('2222222222222');
    expect(tidFrom(1n, 0)).toBe('2222222222322');
  });
});
