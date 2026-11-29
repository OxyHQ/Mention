/** Which imported posts have totals worth asking for, and whom to ask. */

import { describe, expect, it } from 'vitest';
import { originTarget } from '../../../connectors/originEngagement/target';

const AT_URI = 'at://did:plc:npxkz3ci2tg5zkernh72s5ki/app.bsky.feed.post/3mzqiaxxmqc2r';
const post = (activityId: string, extra: Record<string, unknown> = {}) => ({
  visibility: 'public',
  status: 'published',
  federation: { activityId },
  ...extra,
});

describe('originTarget', () => {
  it('asks the AppView about a Bluesky post, native or through Bridgy Fed', () => {
    const expected = { network: 'bluesky', uri: AT_URI, host: 'bluesky' };
    expect(originTarget(post(AT_URI))).toEqual(expected);
    expect(originTarget(post(`https://bsky.brid.gy/convert/ap/${AT_URI}`))).toEqual(expected);
  });

  it("asks for the tweet behind a bird.makeup status, never the mirror's own counts", () => {
    expect(originTarget(post('https://bird.makeup/users/someone/statuses/1234567890'))).toEqual({
      network: 'x',
      tweetId: '1234567890',
      host: 'api.fxtwitter.com',
    });
    // A mirror whose ids are its own names no original.
    expect(originTarget(post('https://mastox.eu/users/someone/statuses/1'))).toBeUndefined();
    expect(
      originTarget(post('https://kilogram.makeup/users/someone/statuses/AbCdEf12')),
    ).toBeUndefined();
  });

  it('asks an ActivityPub post of its own server', () => {
    const uri = 'https://mastodon.social/users/a/statuses/1';
    expect(originTarget(post(uri))).toEqual({
      network: 'activitypub',
      uri,
      host: 'mastodon.social',
    });
  });

  it('asks nothing about a post that is limited, unpublished or a repost', () => {
    for (const extra of [
      { visibility: 'followers_only' },
      { visibility: 'direct' },
      { visibility: 'private' },
      { status: 'draft' },
      { status: 'restricted' },
      { boostOf: 'original' },
    ]) {
      expect(originTarget(post(AT_URI, extra))).toBeUndefined();
    }
  });

  it('asks nothing about a native post or an id that is not an address', () => {
    expect(originTarget({ visibility: 'public', status: 'published' })).toBeUndefined();
    for (const uri of [
      'tag:mention.earth,2026:x-history/a/repost/1',
      'instagram:AbCdEf12',
      'http://example.social/users/a/statuses/1',
      'https://web.brid.gy/convert/ap/https://example.com/post',
      'at://did:plc:npxkz3ci2tg5zkernh72s5ki/app.bsky.graph.starterpack/1',
      'https://mention.earth/ap/users/a/posts/1',
    ]) {
      expect(originTarget(post(uri)), uri).toBeUndefined();
    }
  });
});
