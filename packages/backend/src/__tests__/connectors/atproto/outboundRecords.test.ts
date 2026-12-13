import { describe, expect, it } from 'vitest';
import {
  profileAddress,
  profileDescription,
  type RecordFit,
  wantsLinkBack,
} from '../../../connectors/atproto/outbound/linkBack';
import {
  buildEmbed,
  buildPostRecord,
  buildProfileRecord,
  selfLabels,
  type UploadedImage,
} from '../../../connectors/atproto/outbound/records';
import { graphemeLength } from '../../../connectors/atproto/outbound/richText';
import type { BlobRef } from '../../../connectors/atproto/pds/pdsClient';

const blob = (cid: string): BlobRef => ({
  $type: 'blob',
  ref: { $link: cid },
  mimeType: 'image/webp',
  size: 1000,
});
const image = (cid: string, extra: Partial<UploadedImage> = {}): UploadedImage => ({
  blob: blob(cid),
  ...extra,
});
const QUOTE = { uri: 'at://did:plc:x/app.bsky.feed.post/3k', cid: 'bafyquote' };
const CARD = { uri: 'https://example.com', title: 'Example', description: 'A page' };

describe('buildEmbed', () => {
  it('carries up to four images with alt text and aspect ratio', () => {
    const embed = buildEmbed({
      images: [
        image('a', { alt: 'a cat', width: 1200, height: 800 }),
        image('b'),
        image('c'),
        image('d'),
        image('e'),
      ],
    });
    expect(embed?.$type).toBe('app.bsky.embed.images');
    const images = (embed as { images: Array<Record<string, unknown>> }).images;
    expect(images).toHaveLength(4);
    expect(images[0]).toEqual({
      image: blob('a'),
      alt: 'a cat',
      aspectRatio: { width: 1200, height: 800 },
    });
    expect(images[1]).toEqual({ image: blob('b'), alt: '' });
  });

  it('quotes with app.bsky.embed.record, or recordWithMedia beside images or a card', () => {
    expect(buildEmbed({ quote: QUOTE, images: [] })).toEqual({
      $type: 'app.bsky.embed.record',
      record: QUOTE,
    });
    const withImages = buildEmbed({ quote: QUOTE, images: [image('a')] });
    expect(withImages).toMatchObject({
      $type: 'app.bsky.embed.recordWithMedia',
      record: { $type: 'app.bsky.embed.record', record: QUOTE },
      media: { $type: 'app.bsky.embed.images' },
    });
    expect(buildEmbed({ quote: QUOTE, images: [], card: CARD })).toMatchObject({
      $type: 'app.bsky.embed.recordWithMedia',
      media: { $type: 'app.bsky.embed.external' },
    });
  });

  it('uses the link card only for a post without images', () => {
    expect(buildEmbed({ images: [], card: { ...CARD, thumb: blob('t') } })).toEqual({
      $type: 'app.bsky.embed.external',
      external: { ...CARD, thumb: blob('t') },
    });
    expect(buildEmbed({ images: [image('a')], card: CARD })?.$type).toBe('app.bsky.embed.images');
    expect(buildEmbed({ images: [] })).toBeUndefined();
  });
});

describe('labels and records', () => {
  it('labels a sensitive post with a self-label and nothing else', () => {
    expect(selfLabels(false)).toBeUndefined();
    expect(selfLabels(true)).toEqual({
      $type: 'com.atproto.label.defs#selfLabels',
      values: [{ val: 'graphic-media' }],
    });
  });

  it('writes the post with its own time, its language and no empty fields', () => {
    const createdAt = new Date('2026-11-20T08:00:00.000Z');
    expect(
      buildPostRecord({ text: 'hola', facets: [], createdAt, langs: ['es'], sensitive: false }),
    ).toEqual({
      $type: 'app.bsky.feed.post',
      text: 'hola',
      langs: ['es'],
      createdAt: '2026-11-20T08:00:00.000Z',
    });
    const reply = { root: QUOTE, parent: QUOTE };
    expect(
      buildPostRecord({ text: 'x', facets: [], createdAt, langs: [], reply, sensitive: true }),
    ).toMatchObject({ reply, labels: { values: [{ val: 'graphic-media' }] } });
  });

  it('cuts a display name to 64 graphemes', () => {
    const record = buildProfileRecord({
      displayName: '😀'.repeat(70),
      description: '',
      createdAt: new Date(0),
    });
    expect(graphemeLength(record.displayName as string)).toBe(64);
    expect(record).not.toHaveProperty('description');
  });
});

describe('link back (proposed rule, owner decision pending)', () => {
  const fits: RecordFit = {
    textTooLong: false,
    hasPoll: false,
    imageCount: 1,
    imagesLeftOut: 0,
    hasVideo: false,
    hasUnsupported: false,
  };

  it('is left out of a post the record carries whole', () => {
    expect(wantsLinkBack(fits)).toBe(false);
  });

  it.each<[string, Partial<RecordFit>]>([
    ['the text is cut', { textTooLong: true }],
    ['a poll', { hasPoll: true }],
    ['more than four images', { imageCount: 5 }],
    ['an image that could not be uploaded', { imagesLeftOut: 1 }],
    ['a video', { hasVideo: true }],
    ['an attachment a record has no place for', { hasUnsupported: true }],
  ])('is added when %s', (_, change) => {
    expect(wantsLinkBack({ ...fits, ...change })).toBe(true);
  });

  it('ends the profile description with the profile address, within 256 graphemes', () => {
    const address = profileAddress('https://mention.org/', 'nate');
    expect(address).toBe('mention.org/@nate');
    expect(profileDescription('Hello', address)).toBe('Hello\n\nmention.org/@nate');
    expect(profileDescription('', address)).toBe('mention.org/@nate');
    const long = profileDescription('x'.repeat(400), address);
    expect(graphemeLength(long)).toBe(256);
    expect(long.endsWith('…\n\nmention.org/@nate')).toBe(true);
  });
});
