/**
 * What each payload shape says about a post's totals, and which payload may speak
 * for which origin.
 */

import { describe, expect, it } from 'vitest';

import {
  activityPubCounts,
  blueskyViewCounts,
  fxTweetCounts,
  hasOriginTotal,
  mastodonStatusCounts,
} from '../../../connectors/originEngagement/counts';
import {
  originOfObject,
  originTarget,
  payloadSpeaksForOrigin,
} from '../../../connectors/originEngagement/target';

const AT = 'at://did:plc:abc/app.bsky.feed.post/3k';
const TWEET = 'https://bird.makeup/users/nasa/statuses/2119';
const BRIDGY = `https://bsky.brid.gy/convert/ap/${AT}`;
const NOTE = 'https://mastodon.example/users/alice/statuses/1';

describe('origin totals in payloads', () => {
  it('reads a Bluesky view', () => {
    expect(
      blueskyViewCounts({ likeCount: 5, repostCount: 0, replyCount: 2, quoteCount: 1 }),
    ).toEqual({ likes: 5, reposts: 0, replies: 2, quotes: 1 });
  });

  it('reads a Mastodon object, whose replies carry no total', () => {
    expect(
      activityPubCounts({
        likes: { type: 'Collection', totalItems: 7 },
        shares: { type: 'Collection', totalItems: 3 },
        replies: { type: 'Collection', first: {} },
      }),
    ).toEqual({ likes: 7, reposts: 3 });
  });

  it('reads the Pleroma field names', () => {
    expect(activityPubCounts({ like_count: 4, announcement_count: 1, repliesCount: 2 })).toEqual({
      likes: 4,
      reposts: 1,
      replies: 2,
    });
  });

  it('reads both FxTwitter shapes', () => {
    expect(fxTweetCounts({ likes: 9, reposts: 2, replies: 1, quotes: 0 })).toEqual({
      likes: 9,
      reposts: 2,
      replies: 1,
      quotes: 0,
    });
    expect(fxTweetCounts({ retweets: 6 })).toEqual({ reposts: 6 });
  });

  it('reads a Mastodon API status', () => {
    expect(
      mastodonStatusCounts({ favourites_count: 3, reblogs_count: 2, replies_count: 1 }),
    ).toEqual({ likes: 3, reposts: 2, replies: 1 });
  });

  it.each([-1, 1.5, '3', null, 2 ** 31, Number.NaN])(
    'leaves out %s, never reading it as zero',
    (bad) => {
      expect(blueskyViewCounts({ likeCount: bad, repostCount: 1 })).toEqual({ reposts: 1 });
    },
  );

  it('answers nothing for what is not an object', () => {
    expect(activityPubCounts('https://x.example/1')).toEqual({});
    expect(blueskyViewCounts(undefined)).toEqual({});
  });

  it('asks for a first row only above zero', () => {
    expect(hasOriginTotal({})).toBe(false);
    expect(hasOriginTotal({ likes: 0, reposts: 0 })).toBe(false);
    expect(hasOriginTotal({ likes: 0, replies: 1 })).toBe(true);
  });
});

describe('which origin an object has', () => {
  it('names Bluesky natively and through Bridgy Fed, X through bird.makeup', () => {
    expect(originOfObject(AT)).toMatchObject({ source: 'atproto', uri: AT });
    expect(originOfObject(BRIDGY)).toMatchObject({ source: 'atproto', uri: AT });
    expect(originOfObject(TWEET)).toMatchObject({ source: 'x', tweetId: '2119' });
    expect(originOfObject(NOTE)).toMatchObject({ source: 'activitypub', host: 'mastodon.example' });
  });

  it.each([
    'https://mastox.eu/users/nasa/statuses/1',
    'https://kilogram.makeup/users/nasa/statuses/Cabcde12345',
    'instagram:Cabcde12345',
    'http://insecure.example/notes/1',
    'at://did:plc:abc/app.bsky.feed.like/3k',
  ])('has none for %s', (uri) => {
    expect(originOfObject(uri)).toBeUndefined();
  });

  it('takes a payload only from the origin itself', () => {
    expect(payloadSpeaksForOrigin('atproto', AT)).toBe(true);
    expect(payloadSpeaksForOrigin('activitypub', NOTE)).toBe(true);
    expect(payloadSpeaksForOrigin('x', TWEET)).toBe(true);
    // A bridge's or a mirror's own numbers are not the origin's.
    expect(payloadSpeaksForOrigin('atproto', BRIDGY)).toBe(false);
    expect(payloadSpeaksForOrigin('activitypub', BRIDGY)).toBe(false);
    expect(payloadSpeaksForOrigin('activitypub', TWEET)).toBe(false);
  });

  it.each([
    [{ visibility: 'followers_only' }],
    [{ visibility: 'public', status: 'draft' }],
    [{ visibility: 'public', boostOf: 'other' }],
  ])('asks nothing about %o', (post) => {
    expect(originTarget({ ...post, federation: { activityId: NOTE } })).toBeUndefined();
  });

  it('asks about a public, published original', () => {
    expect(
      originTarget({ visibility: 'public', status: 'published', federation: { activityId: NOTE } }),
    ).toBeDefined();
  });
});
