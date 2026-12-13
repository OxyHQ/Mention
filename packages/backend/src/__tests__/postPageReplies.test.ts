import { describe, expect, it } from 'bun:test';
import type { HydratedPost } from '@mention/shared-types';
import type { PostRecord } from '../db/posts/postRecord';
import {
  PAGE_REPLY_LIMIT,
  pageReplies,
  selectIndexableReplies,
  withPageReplies,
} from '../services/webshell/postPageReplies';
import { renderPostList } from '../services/webshell/prerender';
import { mapPostOg, type OgData, type PostOgSafety } from '../services/webshell/webShellRenderer';

const SAFE: PostOgSafety = { requiresWarning: false };

/** A stored reply, as the selection reads it. */
function replyRow(id: string, overrides: Record<string, unknown> = {}): PostRecord {
  return {
    id,
    oxyUserId: `author-${id}`,
    visibility: 'public',
    status: 'published',
    hashtags: [],
    content: { variants: [{ text: `words of ${id}` }], media: [] },
    postClassification: {},
    metadata: {},
    ...overrides,
  } as unknown as PostRecord;
}

const everyoneIndexable = async () => ({ indexable: true });

/** The rows the page reads: these replies, of which `total` are indexable in all. */
const thread = (rows: PostRecord[], total = rows.length) => ({ rows, total });
const ids = (rows: { id: string }[]) => rows.map((row) => row.id);

describe('selectIndexableReplies', () => {
  it('keeps public replies by indexable authors, in thread order', async () => {
    const { chosen, eligible } = await selectIndexableReplies(
      thread([replyRow('a'), replyRow('b'), replyRow('c')]),
      everyoneIndexable,
    );
    expect(ids(chosen)).toEqual(['a', 'b', 'c']);
    expect(eligible).toBe(3);
  });

  it('leaves out replies that are not public and published', async () => {
    const rows = [
      replyRow('public'),
      replyRow('followers', { visibility: 'followers_only' }),
      replyRow('private', { visibility: 'private' }),
      replyRow('draft', { status: 'draft' }),
    ];
    const { chosen, eligible } = await selectIndexableReplies(thread(rows), everyoneIndexable);
    expect(ids(chosen)).toEqual(['public']);
    expect(eligible).toBe(1);
  });

  it('leaves out sensitive replies and ones behind a content warning, whoever wrote them', async () => {
    const rows = [
      replyRow('flagged', { metadata: { isSensitive: true } }),
      replyRow('classified', { postClassification: { sensitive: true } }),
      replyRow('warned', { federation: { spoilerText: 'cw: politics' } }),
      replyRow('fine'),
    ];
    const { chosen, eligible } = await selectIndexableReplies(thread(rows), everyoneIndexable);
    expect(ids(chosen)).toEqual(['fine']);
    expect(eligible).toBe(1);
  });

  it('leaves out replies by authors who are not indexable (opted out, origin said no, adult)', async () => {
    const rows = [replyRow('a'), replyRow('b'), replyRow('c')];
    const { chosen, eligible } = await selectIndexableReplies(thread(rows), async (row) => ({
      indexable: row.id !== 'b',
    }));
    expect(ids(chosen)).toEqual(['a', 'c']);
    expect(eligible).toBe(2);
  });

  it('leaves out, and does not count, a reply with no words to quote', async () => {
    const pictureOnly = replyRow('picture', { content: { variants: [{ text: ' ' }], media: [] } });
    const { chosen, eligible } = await selectIndexableReplies(
      thread([pictureOnly, replyRow('words')]),
      everyoneIndexable,
    );
    expect(ids(chosen)).toEqual(['words']);
    expect(eligible).toBe(1);
  });

  it('counts a reply that is only emoji', async () => {
    const emoji = replyRow('emoji', { content: { variants: [{ text: '✨✨' }], media: [] } });
    const { chosen, eligible } = await selectIndexableReplies(thread([emoji]), everyoneIndexable);
    expect(ids(chosen)).toEqual(['emoji']);
    expect(eligible).toBe(1);
  });

  it('has no eligible reply when the only reply is by an author who is not indexable', async () => {
    const { chosen, eligible } = await selectIndexableReplies(
      thread([replyRow('only')]),
      async () => ({
        indexable: false,
      }),
    );
    expect(chosen).toEqual([]);
    expect(eligible).toBe(0);
  });

  it('never asks about an author whose reply is already out', async () => {
    const asked: string[] = [];
    await selectIndexableReplies(
      thread([
        replyRow('x', { visibility: 'private' }),
        replyRow('y', { metadata: { isSensitive: true } }),
      ]),
      async (row) => {
        asked.push(row.id);
        return { indexable: true };
      },
    );
    expect(asked).toEqual([]);
  });

  it(`lists at most ${PAGE_REPLY_LIMIT}, the first ones of the thread, but counts them all`, async () => {
    const rows = Array.from({ length: 25 }, (_, index) => replyRow(`r${index + 1}`));
    const { chosen, eligible } = await selectIndexableReplies(thread(rows, 25), everyoneIndexable);
    expect(ids(chosen)).toEqual(
      Array.from({ length: PAGE_REPLY_LIMIT }, (_, index) => `r${index + 1}`),
    );
    expect(eligible).toBe(25);
  });

  it('counts replies beyond the ones read, which the rows already found indexable', async () => {
    const rows = Array.from({ length: 30 }, (_, index) => replyRow(`r${index + 1}`));
    const { eligible } = await selectIndexableReplies(thread(rows, 140), everyoneIndexable);
    expect(eligible).toBe(140);
  });

  it('fills the page from later replies when early ones are hidden, still in thread order', async () => {
    const rows = Array.from({ length: 14 }, (_, index) => replyRow(`r${index + 1}`));
    const hidden = new Set(['r2', 'r5']);
    const { chosen, eligible } = await selectIndexableReplies(thread(rows), async (row) => ({
      indexable: !hidden.has(row.id),
    }));
    expect(ids(chosen)).toEqual(['r1', 'r3', 'r4', 'r6', 'r7', 'r8', 'r9', 'r10', 'r11', 'r12']);
    // 14 the rows found, less the 2 turned away on the way.
    expect(eligible).toBe(12);
  });

  it('loses only the reply whose author could not be read, and asks no further batch', async () => {
    const rows = Array.from({ length: PAGE_REPLY_LIMIT * 2 }, (_, index) => replyRow(`r${index}`));
    const asked: string[] = [];
    const outage = new Error('Request timed out after 5000ms');

    const { chosen, eligible, failure } = await selectIndexableReplies(
      thread(rows),
      async (row) => {
        asked.push(row.id);
        if (row.id === 'r1') throw outage;
        return { indexable: true };
      },
    );

    expect(ids(chosen)).toEqual(['r0', 'r2', 'r3', 'r4', 'r5', 'r6', 'r7', 'r8', 'r9']);
    expect(failure?.error).toBe(outage);
    expect(eligible).toBe(rows.length - 1);
    expect(asked).toHaveLength(PAGE_REPLY_LIMIT);
  });

  it('is empty for a post nobody answered', async () => {
    expect(await selectIndexableReplies(thread([]), everyoneIndexable)).toEqual({
      chosen: [],
      eligible: 0,
    });
  });
});

/** A hydrated reply, as the page lists it. */
function hydratedReply(id: string, text: string, overrides: Record<string, unknown> = {}) {
  return {
    id,
    user: { id: `u-${id}`, username: `user${id}`, name: { displayName: `User ${id}` } },
    content: { text },
    metadata: { createdAt: `2026-12-01T10:0${id}:00.000Z` },
    ...overrides,
  } as unknown as HydratedPost;
}

/** The card of a post whose row says `replies` replies. */
function postCard(replies: number | null): OgData {
  return mapPostOg(
    {
      id: 'p1',
      user: { id: 'u', username: 'nate', name: { displayName: 'Nate' } },
      content: { text: 'a post' },
      metadata: { createdAt: '2026-12-01T09:00:00.000Z' },
      engagement: { likes: 2, downvotes: 0, reposts: 1, replies },
      stats: {},
    } as unknown as HydratedPost,
    'p1',
    SAFE,
  );
}

const counters = (og: OgData) =>
  Object.fromEntries(
    ((og.jsonLd?.interactionStatistic ?? []) as Record<string, unknown>[]).map((counter) => [
      String(counter.interactionType).split('/').pop(),
      counter.userInteractionCount,
    ]),
  );

describe('pageReplies', () => {
  it('lists the same replies in the page and in its comments, in order', () => {
    const shown = pageReplies([hydratedReply('1', 'first'), hydratedReply('2', 'second')]);

    expect(shown.list.map((item) => item.text)).toEqual(['first', 'second']);
    expect(shown.comment).toEqual([
      {
        '@type': 'Comment',
        url: 'https://mention.earth/p/1',
        text: 'first',
        datePublished: '2026-12-01T10:01:00.000Z',
        author: expect.objectContaining({
          '@type': 'Person',
          name: 'User 1',
          url: 'https://mention.earth/@user1',
        }),
      },
      expect.objectContaining({ url: 'https://mention.earth/p/2', text: 'second' }),
    ]);
    expect(shown.comment.map((comment) => comment.url)).toEqual(
      shown.list.map((item) => `https://mention.earth${item.path}`),
    );
  });

  it('states the likes and reposts the page prints, never a zero, a hidden or a reply count', () => {
    const shown = pageReplies([
      hydratedReply('1', 'liked', {
        engagement: { likes: 3, reposts: 1, replies: 4, downvotes: 0 },
      }),
      hydratedReply('2', 'quiet', { engagement: { likes: 0, reposts: null, replies: 0 } }),
    ]);

    expect(shown.comment[0]?.interactionStatistic).toEqual([
      expect.objectContaining({
        interactionType: 'https://schema.org/LikeAction',
        userInteractionCount: 3,
      }),
      expect.objectContaining({
        interactionType: 'https://schema.org/ShareAction',
        userInteractionCount: 1,
      }),
    ]);
    expect(shown.comment[1]).not.toHaveProperty('interactionStatistic');
    const html = renderPostList(shown.list, 'Replies');
    expect(html).toContain('<b>3</b> likes');
    expect(html).toContain('<b>1</b> repost<');
    expect(html.match(/class="mp-item-counts"/g)).toHaveLength(1);
  });

  it('says what the page shows, down to a long reply being cut', () => {
    const long = 'word '.repeat(300).trim();
    const shown = pageReplies([hydratedReply('1', long)]);
    expect(shown.comment[0]?.text).toBe(shown.list[0]?.text);
    expect((shown.comment[0]?.text as string).length).toBeLessThan(long.length);
  });

  it('leaves out, in both, a reply with no author to name or nothing to say', () => {
    const shown = pageReplies([
      hydratedReply('1', 'kept'),
      hydratedReply('2', '   '),
      hydratedReply('3', 'nobody', { user: { id: 'x', username: '', name: {} } }),
    ]);
    expect(shown.list).toHaveLength(1);
    expect(shown.comment).toHaveLength(1);
    expect(shown.skipped).toBe(2);
  });

  it('leaves out a reply with no date, and dates every comment in ISO 8601', () => {
    const shown = pageReplies([
      hydratedReply('1', 'dated', { metadata: { createdAt: '2026-12-01T10:01:00Z' } }),
      hydratedReply('2', 'undated', { metadata: {} }),
      hydratedReply('3', 'garbled', { metadata: { createdAt: 'yesterday' } }),
    ]);
    expect(shown.comment).toHaveLength(1);
    expect(shown.comment[0]?.datePublished).toBe('2026-12-01T10:01:00.000Z');
  });

  it('gives every comment an author name, a date and words, an emoji-only one included', () => {
    const unnamed = hydratedReply('2', '🇪🇺 🇪🇪', {
      user: { id: 'x', username: 'ana@example.social', name: {} },
    });
    const shown = pageReplies([hydratedReply('1', '✨✨'), unnamed]);

    expect(shown.comment).toHaveLength(2);
    for (const comment of shown.comment) {
      const author = comment.author as Record<string, unknown>;
      expect(String(author.name).length).toBeGreaterThan(0);
      expect(String(comment.text).length).toBeGreaterThan(0);
      expect(String(comment.datePublished)).toMatch(/^\d{4}-\d\d-\d\dT[\d:.]+Z$/);
    }
    expect(shown.comment[0]?.text).toBe('✨✨');
    expect((shown.comment[1]?.author as Record<string, unknown>).name).toBe('@ana@example.social');
  });
});

describe('withPageReplies', () => {
  it('adds the comments and states the reply count everywhere it appears', () => {
    const shown = pageReplies([hydratedReply('1', 'first'), hydratedReply('2', 'second')]);
    const og = withPageReplies(postCard(2), shown, 2);

    expect(og.jsonLd?.comment).toEqual(shown.comment);
    expect(og.jsonLd?.commentCount).toBe(2);
    expect(counters(og)).toEqual({ LikeAction: 2, ShareAction: 1, CommentAction: 2 });
  });

  it('counts every eligible reply, not only the ten it lists', () => {
    const replies = Array.from({ length: PAGE_REPLY_LIMIT }, (_, index) =>
      hydratedReply(String(index), `reply ${index}`),
    );
    const shown = pageReplies(replies);
    const og = withPageReplies(postCard(37), shown, 37);

    expect(og.jsonLd?.comment).toHaveLength(PAGE_REPLY_LIMIT);
    expect(og.jsonLd?.commentCount).toBe(37);
    expect(counters(og).CommentAction).toBe(37);
  });

  it('states the eligible count as it is now, not the cached card’s', () => {
    const og = withPageReplies(postCard(0), pageReplies([hydratedReply('1', 'late')]), 1);

    expect(og.jsonLd?.commentCount).toBe(1);
    expect(counters(og).CommentAction).toBe(1);
    expect(og.jsonLd?.comment).toHaveLength(1);
  });

  it('never invents a comment: a post nobody answered has none and a count of 0', () => {
    const og = withPageReplies(postCard(0), pageReplies([]), 0);

    expect(og.jsonLd).not.toHaveProperty('comment');
    expect(og.jsonLd?.commentCount).toBe(0);
    expect(counters(og)).toEqual({ LikeAction: 2, ShareAction: 1, CommentAction: 0 });
  });

  it('says 0, with no comment, when every reply is hidden from search engines', () => {
    // The row (and the card) say one reply, by an author who is not indexable: none is eligible.
    const og = withPageReplies(postCard(1), pageReplies([]), 0);

    expect(og.jsonLd).not.toHaveProperty('comment');
    expect(og.jsonLd?.commentCount).toBe(0);
    expect(counters(og).CommentAction).toBe(0);
  });

  it('takes off the count a reply that turned out not to be showable', () => {
    const shown = pageReplies([hydratedReply('1', 'kept'), hydratedReply('2', '  ')]);
    const og = withPageReplies(postCard(2), shown, 2);

    expect(og.jsonLd?.comment).toHaveLength(1);
    expect(og.jsonLd?.commentCount).toBe(1);
    expect(counters(og).CommentAction).toBe(1);
  });

  it('states no count at all, not the card’s, when the replies could not be read', () => {
    const card = {
      ...postCard(3),
      prerender: { counts: { likes: 2, replies: 3 } },
    } as unknown as OgData;
    const og = withPageReplies(card, pageReplies([]), undefined);

    expect(og.jsonLd).not.toHaveProperty('commentCount');
    expect(og.jsonLd).not.toHaveProperty('comment');
    expect(counters(og)).toEqual({ LikeAction: 2, ShareAction: 1 });
    expect(og.prerender?.counts).toEqual({ likes: 2, replies: undefined });
  });

  it('counts only what it lists when some replies could not be read', () => {
    const og = withPageReplies(postCard(9), pageReplies([hydratedReply('1', 'read')]), 8, true);

    expect(og.jsonLd?.comment).toHaveLength(1);
    expect(og.jsonLd?.commentCount).toBe(1);
    expect(counters(og).CommentAction).toBe(1);
  });

  it('states no count, not even 0, when replies exist and none can be listed', () => {
    // Every reply lookup failed; every hydrated reply was unshowable; a long
    // thread whose first replies are all hidden.
    for (const og of [
      withPageReplies(postCard(4), pageReplies([]), 4, true),
      withPageReplies(postCard(4), pageReplies([hydratedReply('1', ' ')]), 1),
      withPageReplies(postCard(100), pageReplies([]), 70),
    ]) {
      expect(og.jsonLd).not.toHaveProperty('commentCount');
      expect(counters(og)).not.toHaveProperty('CommentAction');
    }
  });

  it('says nothing of a count its author hid', () => {
    const og = withPageReplies(postCard(null), pageReplies([]), 5);

    expect(og.jsonLd).not.toHaveProperty('commentCount');
    expect(counters(og)).not.toHaveProperty('CommentAction');
  });

  it('prints the same count in the page’s own counts row', () => {
    const card = { ...postCard(0), prerender: { counts: { likes: 2 } } } as unknown as OgData;
    const og = withPageReplies(card, pageReplies([hydratedReply('1', 'x')]), 4);

    expect(og.prerender?.counts).toEqual({ likes: 2, replies: 4 });
  });

  it('prints 0 replies, and lists none, when none is eligible', () => {
    const card = { ...postCard(1), prerender: { counts: { replies: 1 } } } as unknown as OgData;
    const og = withPageReplies(card, pageReplies([]), 0);

    expect(og.prerender?.counts.replies).toBe(0);
  });
});
