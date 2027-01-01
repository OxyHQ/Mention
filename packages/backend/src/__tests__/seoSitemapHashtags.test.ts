import { describe, expect, it } from 'bun:test';
import { normalizeHashtag } from '../utils/textProcessing';
import {
  type HashtagTally,
  SITEMAP_CORE_HASHTAGS,
  SITEMAP_HASHTAG_MIN_AUTHORS,
  SITEMAP_HASHTAG_MIN_POSTS,
  SITEMAP_HASHTAG_WINDOW_DAYS,
  SITEMAP_POLICY,
  hashtagQualifiesForSitemap,
  selectSitemapHashtags,
} from '../services/webshell/seoSitemap';

/** A hashtag as the walk tallied it: `windowPosts` of the last 180 days by `authors`. */
function tally(windowPosts: number, authors: number, rest: Partial<HashtagTally> = {}) {
  return {
    posts: windowPosts,
    windowPosts,
    windowAuthors: Array.from(
      { length: Math.min(authors, SITEMAP_HASHTAG_MIN_AUTHORS) },
      (_, index) => `author-${index}`,
    ),
    lastModified: '2026-12-01T00:00:00.000Z',
    recent: [],
    ...rest,
  } satisfies HashtagTally;
}

const select = (entries: Record<string, HashtagTally>) =>
  selectSitemapHashtags(new Map(Object.entries(entries)));
const listedNames = (entries: Record<string, HashtagTally>) =>
  select(entries).listed.map(([tag]) => tag);

describe('the hashtag sitemap threshold', () => {
  it('is five posts of the last 180 days from three accounts', () => {
    expect(SITEMAP_HASHTAG_MIN_POSTS).toBe(5);
    expect(SITEMAP_HASHTAG_MIN_AUTHORS).toBe(3);
    expect(SITEMAP_HASHTAG_WINDOW_DAYS).toBe(180);
  });

  it('lists a tag with exactly five posts from exactly three accounts', () => {
    expect(hashtagQualifiesForSitemap(tally(5, 3))).toBe(true);
  });

  it('lists a tag above both thresholds', () => {
    expect(hashtagQualifiesForSitemap(tally(500, 40))).toBe(true);
  });

  it('leaves out a tag one post short, whoever wrote them', () => {
    expect(hashtagQualifiesForSitemap(tally(4, 3))).toBe(false);
    expect(hashtagQualifiesForSitemap(tally(4, 4))).toBe(false);
  });

  it('leaves out a tag one account short, however many posts it has', () => {
    expect(hashtagQualifiesForSitemap(tally(5, 2))).toBe(false);
    expect(hashtagQualifiesForSitemap(tally(5_000, 1))).toBe(false);
  });

  it('leaves out a tag nothing of the window carries, whatever it carried before', () => {
    // Posts of any age count in `posts`; only the window's decide.
    expect(hashtagQualifiesForSitemap(tally(0, 0, { posts: 9_000 }))).toBe(false);
    expect(hashtagQualifiesForSitemap(tally(4, 3, { posts: 9_000 }))).toBe(false);
  });

  it('reads a tag that has no author of the window recorded as short', () => {
    expect(hashtagQualifiesForSitemap({ windowPosts: 10, windowAuthors: undefined })).toBe(false);
    expect(hashtagQualifiesForSitemap({ windowPosts: 10, windowAuthors: [] })).toBe(false);
  });
});

describe('which hashtags the sitemap lists', () => {
  it('lists the tags that qualify, in name order, and no other', () => {
    expect(
      listedNames({
        zebra: tally(5, 3),
        apple: tally(8, 6),
        lonely: tally(50, 1),
        few: tally(4, 4),
        stale: tally(0, 0, { posts: 100 }),
      }),
    ).toEqual(['apple', 'zebra']);
  });

  it('keeps the core topics whatever their count, while their page is indexable', () => {
    expect(SITEMAP_CORE_HASHTAGS).toEqual(['fediverse', 'activitypub', 'bluesky', 'mastodon']);
    // Each is in the spelling the hashtag page is served at.
    for (const tag of SITEMAP_CORE_HASHTAGS) expect(normalizeHashtag(tag)).toBe(tag);

    expect(
      listedNames({
        fediverse: tally(1, 1),
        activitypub: tally(2, 1),
        bluesky: tally(0, 0, { posts: 3 }),
        mastodon: tally(5, 2),
        unrelated: tally(4, 4),
      }),
    ).toEqual(['activitypub', 'bluesky', 'fediverse', 'mastodon']);
  });

  it('lists a core topic once, when it qualifies as well', () => {
    expect(listedNames({ fediverse: tally(400, 90) })).toEqual(['fediverse']);
  });

  it('does not list a core topic no listable post carries: its page is empty', () => {
    expect(listedNames({ fediverse: tally(0, 0, { posts: 0 }), mastodon: tally(0, 0) })).toEqual(
      [],
    );
  });

  it('does not list a core topic that is adult', () => {
    // At least 30% of the newest posts adult: the page is `noindex`.
    const adultShare = [1, 3, 5, 7, 9, 11].map((entry) => entry * 2 + 1);
    expect(listedNames({ bluesky: tally(9, 5, { recent: adultShare }) })).toEqual([]);
  });

  it('does not list an adult tag, however many accounts use it', () => {
    expect(listedNames({ porn: tally(50, 30), clean: tally(5, 3) })).toEqual(['clean']);
  });

  it('links from the homepage only tags it lists, most accounts first', () => {
    const recent = (authors: number) => new Set(Array.from({ length: authors }, (_, i) => `a${i}`));
    const { listed, top } = select({
      quiet: tally(6, 3, { recentAuthors: recent(3) }),
      busy: tally(30, 30, { recentAuthors: recent(30) }),
      // One account posting a lot is one account: never linked, never listed.
      bot: tally(900, 1, { recentAuthors: recent(1) }),
      // A core topic with a handful of posts is listed, not put on the homepage.
      fediverse: tally(2, 1, { recentAuthors: recent(1) }),
    });

    expect(top).toEqual(['busy', 'quiet']);
    const names = listed.map(([tag]) => tag);
    for (const tag of top) expect(names).toContain(tag);
    expect(names).not.toContain('bot');
  });

  it('links at most twenty tags', () => {
    const many = Object.fromEntries(
      Array.from({ length: 30 }, (_, index) => [
        `tag${String(index).padStart(2, '0')}`,
        tally(5, 3),
      ]),
    );
    expect(select(many).top).toHaveLength(20);
    expect(select(many).listed).toHaveLength(30);
  });
});

describe('the sitemap policy', () => {
  it('was bumped for the hashtag threshold and the internal accounts', () => {
    // A catalog built under an earlier policy is due at once, hashtags included.
    expect(SITEMAP_POLICY).toBeGreaterThanOrEqual(15);
  });
});
