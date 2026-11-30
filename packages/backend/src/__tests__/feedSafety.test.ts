import { describe, expect, it } from 'bun:test';

import {
  isSensitivePost,
  isSfw,
  isDiscoverable,
  filterDiscoverable,
  showsSensitivePost,
  isFirmlySensitivePost,
  isViewersStoredPost,
} from '../mtn/feed/feedSafety';
import {
  EXPLICIT_ADULT_HASHTAGS,
  NSFW_HASHTAGS,
} from '../services/moderation/contentClassification/nsfw';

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
});

/** Listed tags that also have an everyday meaning. */
const AMBIGUOUS = [
  '18plus',
  'adult',
  'ass',
  'boobs',
  'cam',
  'escort',
  'fetish',
  'naked',
  'nude',
  'pornography',
  'r34',
  'sex',
  'sexy',
  'tits',
  'xxx',
];

describe('feedSafety — which adult hashtags may cover a post', () => {
  it('splits the discovery list into explicit and ambiguous, with nothing left over', () => {
    expect([...EXPLICIT_ADULT_HASHTAGS].filter((tag) => !NSFW_HASHTAGS.has(tag))).toEqual([]);
    expect([...NSFW_HASHTAGS].filter((tag) => !EXPLICIT_ADULT_HASHTAGS.has(tag)).sort()).toEqual(
      AMBIGUOUS,
    );
  });

  it.each(AMBIGUOUS)('leaves #%s to discovery alone', (tag) => {
    // What the classifier stores for any listed tag.
    const post = {
      hashtags: [tag],
      postClassification: { sensitive: true, hashtagsNorm: [tag] },
    };
    expect(isSensitivePost(post)).toBe(true);
    expect(isFirmlySensitivePost(post)).toBe(false);
  });

  it.each([...EXPLICIT_ADULT_HASHTAGS])('covers a post tagged #%s', (tag) => {
    expect(isFirmlySensitivePost({ hashtags: [tag] })).toBe(true);
    expect(isFirmlySensitivePost({ postClassification: { hashtagsNorm: [tag] } })).toBe(true);
  });

  it('still covers an ambiguously tagged post that is flagged for itself', () => {
    expect(isFirmlySensitivePost({ hashtags: ['cam'], metadata: { isSensitive: true } })).toBe(
      true,
    );
    expect(isFirmlySensitivePost({ hashtags: ['cam'], federation: { sensitive: true } })).toBe(
      true,
    );
  });

  it('takes the classifier’s word where no ambiguous tag explains it', () => {
    expect(isFirmlySensitivePost({ postClassification: { sensitive: true } })).toBe(true);
    expect(
      isFirmlySensitivePost({ hashtags: ['art'], postClassification: { sensitive: true } }),
    ).toBe(true);
  });
});

describe('feedSafety — isViewersStoredPost', () => {
  it('knows an author, a channel writer and an accepted collaborator', () => {
    expect(isViewersStoredPost({ oxyUserId: 'me' }, 'me')).toBe(true);
    expect(isViewersStoredPost({ writtenByOxyUserId: 'me' }, 'me')).toBe(true);
    const invited = (status: string) => ({ authorship: [{ oxyUserId: 'me', status }] });
    expect(isViewersStoredPost(invited('accepted'), 'me')).toBe(true);
    expect(isViewersStoredPost(invited('pending'), 'me')).toBe(false);
    expect(isViewersStoredPost({ oxyUserId: 'other' }, 'me')).toBe(false);
    expect(isViewersStoredPost({ oxyUserId: undefined }, undefined)).toBe(false);
  });
});
