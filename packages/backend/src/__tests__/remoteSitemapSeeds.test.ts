import { describe, expect, it } from 'bun:test';
import {
  REMOTE_SEED_LIMIT,
  parseRemoteSitemapSeeds,
} from '../services/webshell/remoteSitemapSeeds';

const POST_ID = '01a2d02b-2e7e-7f3f-b4d7-16b1d3ca50f9';
const LEGACY_ID = '507f1f77bcf86cd799439011';

describe('parseRemoteSitemapSeeds', () => {
  it('reads handles and post ids from profile and post URLs on any host', () => {
    const seeds = parseRemoteSitemapSeeds(
      [
        'https://mention.earth/@NYMag.com%40bsky.social',
        'https://mention.org/@nymag.com@bsky.social/',
        'https://mention.earth/%40alice%40mastodon.example',
        `https://mention.earth/p/${POST_ID}`,
        `https://mention.earth/p/${POST_ID.toUpperCase()}/`,
        `/p/${LEGACY_ID}`,
      ].join('\n'),
    );

    expect(seeds.handles).toEqual(['nymag.com@bsky.social', 'alice@mastodon.example']);
    expect(seeds.postIds).toEqual([POST_ID, LEGACY_ID]);
  });

  it('reads bare handles and ids, and the first cell of a CSV line', () => {
    const seeds = parseRemoteSitemapSeeds(
      `@Bob@Example.Social\ncarol@example.social\n${POST_ID}\nhttps://mention.earth/@dave%40example.social,12,340,0.04\n`,
    );

    expect(seeds.handles).toEqual([
      'bob@example.social',
      'carol@example.social',
      'dave@example.social',
    ]);
    expect(seeds.postIds).toEqual([POST_ID]);
  });

  it('skips what names neither a remote account nor a post', () => {
    const seeds = parseRemoteSitemapSeeds(
      [
        '# exported from Search Console',
        '',
        'Page,Clicks',
        'https://mention.earth/',
        'https://mention.earth/explore',
        'https://mention.earth/hashtag/ccc',
        'https://mention.earth/@nate',
        'nate',
        '@nate',
        'https://mention.earth/p/not-an-id',
        'https://mention.earth/watch/abc',
        'a@b',
      ].join('\n'),
    );

    expect(seeds).toEqual({ handles: [], postIds: [] });
  });

  it('keeps an account once, and no more than the limit of each kind', () => {
    const lines = Array.from(
      { length: REMOTE_SEED_LIMIT + 50 },
      (_, index) => `u${index}@x.example`,
    );
    const seeds = parseRemoteSitemapSeeds(['u0@x.example', ...lines].join('\n'));

    expect(seeds.handles).toHaveLength(REMOTE_SEED_LIMIT);
    expect(new Set(seeds.handles).size).toBe(REMOTE_SEED_LIMIT);
  });
});
