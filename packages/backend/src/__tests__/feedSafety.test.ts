import { describe, expect, it } from 'bun:test';

import {
  isSensitivePost,
  isSfw,
  isDiscoverable,
  filterDiscoverable,
  showsSensitivePost,
} from '../mtn/feed/feedSafety';

/**
 * Unit coverage for the SINGLE shared feed-safety module. Every feed/ranking
 * surface imports this predicate, so this is the one place the gating definition
 * is verified.
 */
describe('feedSafety — isSensitivePost / isSfw', () => {
  it('is false (neutral) for a clean post and nullish input', () => {
    expect(isSensitivePost(null)).toBe(false);
    expect(isSensitivePost(undefined)).toBe(false);
    expect(isSensitivePost({})).toBe(false);
    expect(isSensitivePost({ hashtags: ['tech', 'art'] })).toBe(false);
    expect(isSensitivePost({ postClassification: { sensitive: false } })).toBe(false);
  });

  it('is true when the classifier flagged it sensitive', () => {
    expect(isSensitivePost({ postClassification: { sensitive: true } })).toBe(true);
  });

  it('is true when app metadata marks it sensitive', () => {
    expect(isSensitivePost({ metadata: { isSensitive: true } })).toBe(true);
  });

  it('is true when the federating source flagged it sensitive', () => {
    expect(isSensitivePost({ federation: { sensitive: true } })).toBe(true);
  });

  it('is true when it carries an NSFW/adult hashtag (any case)', () => {
    expect(isSensitivePost({ hashtags: ['nsfw'] })).toBe(true);
    expect(isSensitivePost({ hashtags: ['tech', 'NSFW'] })).toBe(true);
    expect(isSensitivePost({ hashtags: ['onlyfans'] })).toBe(true);
  });

  it('isSfw / isDiscoverable are the exact inverse of isSensitivePost', () => {
    const clean = { hashtags: ['tech'] };
    const dirty = { hashtags: ['nsfw'] };
    expect(isSfw(clean)).toBe(true);
    expect(isSfw(dirty)).toBe(false);
    // isDiscoverable is the intent-revealing alias of isSfw.
    expect(isDiscoverable).toBe(isSfw);
    expect(isDiscoverable(clean)).toBe(true);
    expect(isDiscoverable(dirty)).toBe(false);
  });
});

describe('feedSafety — filterDiscoverable', () => {
  it('keeps only SFW posts and preserves order', () => {
    const posts = [
      { _id: '1', hashtags: ['tech'] },
      { _id: '2', hashtags: ['nsfw'] },
      { _id: '3', postClassification: { sensitive: true } },
      { _id: '4', metadata: { isSensitive: true } },
      { _id: '5', federation: { sensitive: true } },
      { _id: '6', hashtags: ['art'] },
    ];
    expect(filterDiscoverable(posts).map((p) => p._id)).toEqual(['1', '6']);
  });

  it('returns an empty array unchanged', () => {
    expect(filterDiscoverable([])).toEqual([]);
  });
});

describe('feedSafety — showsSensitivePost (hydrated posts)', () => {
  const flagged = { metadata: { isSensitive: true } };
  const clean = { metadata: { isSensitive: false } };

  it('is false for nothing, and for clean posts however they embed each other', () => {
    expect(showsSensitivePost(null)).toBe(false);
    expect(showsSensitivePost({ ...clean, quotedPost: clean, originalPost: clean })).toBe(false);
    expect(showsSensitivePost({ ...clean, repost: { originalPost: null } })).toBe(false);
  });

  it('reads the post and every post embedded in it', () => {
    expect(showsSensitivePost(flagged)).toBe(true);
    expect(showsSensitivePost({ ...clean, repost: { originalPost: flagged } })).toBe(true);
    expect(showsSensitivePost({ ...clean, quotedPost: flagged })).toBe(true);
    expect(showsSensitivePost({ ...clean, originalPost: flagged })).toBe(true);
  });

  it('follows a boost of a quote down to the quoted post', () => {
    const quote = { ...clean, quotedPost: flagged };
    expect(showsSensitivePost({ ...clean, repost: { originalPost: quote } })).toBe(true);
  });
});

describe('feedSafety — showsSensitivePost never withholds the viewer’s own post', () => {
  const theirs = { id: 'x', user: { id: 'author' }, metadata: { isSensitive: true } };
  const mine = { user: { id: 'me' }, metadata: { isSensitive: false } };
  const me = { viewerId: 'me' };

  it('keeps their own flagged post, however ownership shows', () => {
    expect(showsSensitivePost({ ...theirs, user: { id: 'me' } }, me)).toBe(false);
    expect(showsSensitivePost({ ...theirs, viewerState: { isOwner: true } }, me)).toBe(false);
    expect(showsSensitivePost({ ...theirs, viewerState: { isCollaborator: true } }, me)).toBe(
      false,
    );
    expect(
      showsSensitivePost(theirs, { viewerId: 'me', operatedAccountIds: new Set(['author']) }),
    ).toBe(false);
  });

  it('keeps their own boost or quote of someone else’s flagged post', () => {
    expect(showsSensitivePost({ ...mine, repost: { originalPost: theirs } }, me)).toBe(false);
    expect(showsSensitivePost({ ...mine, quotedPost: theirs }, me)).toBe(false);
  });

  it('keeps someone else’s quote of their flagged post', () => {
    const quote = {
      user: { id: 'other' },
      metadata: {},
      quotedPost: { ...theirs, user: { id: 'me' } },
    };
    expect(showsSensitivePost(quote, me)).toBe(false);
    expect(showsSensitivePost(quote, { viewerId: 'third' })).toBe(true);
  });

  it('exempts nothing for a viewer who is signed out', () => {
    expect(showsSensitivePost({ ...theirs, viewerState: { isOwner: true } })).toBe(true);
  });

  it('does not judge the post the viewer opened where another embeds it', () => {
    const quote = { user: { id: 'other' }, metadata: {}, quotedPost: theirs };
    expect(showsSensitivePost(quote, { openedPostId: 'x' })).toBe(false);
    expect(
      showsSensitivePost({ ...quote, metadata: { isSensitive: true } }, { openedPostId: 'x' }),
    ).toBe(true);
  });
});
