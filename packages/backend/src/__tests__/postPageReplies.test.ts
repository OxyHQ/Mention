import { describe, expect, it } from 'bun:test';
import type { HydratedPost } from '@mention/shared-types';
import type { PostRecord } from '../db/posts/postRecord';
import {
  PAGE_REPLY_LIMIT,
  pageReplies,
  selectIndexableReplies,
  withPageReplies,
} from '../services/webshell/postPageReplies';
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

describe('selectIndexableReplies', () => {
  it('keeps public replies by indexable authors, in thread order', async () => {
    const rows = [replyRow('a'), replyRow('b'), replyRow('c')];
    const chosen = await selectIndexableReplies(rows, everyoneIndexable);
    expect(chosen.map((row) => row.id)).toEqual(['a', 'b', 'c']);
  });

  it('leaves out replies that are not public and published', async () => {
    const rows = [
      replyRow('public'),
      replyRow('followers', { visibility: 'followers_only' }),
      replyRow('private', { visibility: 'private' }),
      replyRow('draft', { status: 'draft' }),
    ];
    const chosen = await selectIndexableReplies(rows, everyoneIndexable);
    expect(chosen.map((row) => row.id)).toEqual(['public']);
  });

  it('leaves out sensitive replies and ones behind a content warning, whoever wrote them', async () => {
    const rows = [
      replyRow('flagged', { metadata: { isSensitive: true } }),
      replyRow('classified', { postClassification: { sensitive: true } }),
      replyRow('warned', { federation: { spoilerText: 'cw: politics' } }),
      replyRow('fine'),
    ];
    const chosen = await selectIndexableReplies(rows, everyoneIndexable);
    expect(chosen.map((row) => row.id)).toEqual(['fine']);
  });

  it('leaves out replies by authors who are not indexable (opted out, origin said no, adult)', async () => {
    const rows = [replyRow('a'), replyRow('b'), replyRow('c')];
    const chosen = await selectIndexableReplies(rows, async (row) => ({
      indexable: row.id !== 'b',
    }));
    expect(chosen.map((row) => row.id)).toEqual(['a', 'c']);
  });

  it('never asks about an author whose reply is already out', async () => {
    const asked: string[] = [];
    await selectIndexableReplies(
      [
        replyRow('x', { visibility: 'private' }),
        replyRow('y', { metadata: { isSensitive: true } }),
      ],
      async (row) => {
        asked.push(row.id);
        return { indexable: true };
      },
    );
    expect(asked).toEqual([]);
  });

  it(`lists at most ${PAGE_REPLY_LIMIT}, the first ones of the thread`, async () => {
    const rows = Array.from({ length: 25 }, (_, index) => replyRow(`r${index + 1}`));
    const chosen = await selectIndexableReplies(rows, everyoneIndexable);
    expect(chosen.map((row) => row.id)).toEqual(
      Array.from({ length: PAGE_REPLY_LIMIT }, (_, index) => `r${index + 1}`),
    );
  });

  it('fills the page from later replies when early ones are hidden, still in thread order', async () => {
    const rows = Array.from({ length: 14 }, (_, index) => replyRow(`r${index + 1}`));
    const hidden = new Set(['r2', 'r5']);
    const chosen = await selectIndexableReplies(rows, async (row) => ({
      indexable: !hidden.has(row.id),
    }));
    expect(chosen.map((row) => row.id)).toEqual([
      'r1',
      'r3',
      'r4',
      'r6',
      'r7',
      'r8',
      'r9',
      'r10',
      'r11',
      'r12',
    ]);
  });

  it('is empty for a post nobody answered', async () => {
    expect(await selectIndexableReplies([], everyoneIndexable)).toEqual([]);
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

  it('counts the replies the post has, not only the ones it lists', () => {
    const shown = pageReplies([hydratedReply('1', 'first')]);
    const og = withPageReplies(postCard(1), shown, 37);

    expect(og.jsonLd?.commentCount).toBe(37);
    expect(counters(og).CommentAction).toBe(37);
    expect(og.jsonLd?.comment).toHaveLength(1);
  });

  it('states the row’s count as it is now, not the cached card’s', () => {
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

  it('keeps the count of replies none of which may be listed, with no comment', () => {
    const og = withPageReplies(postCard(3), pageReplies([]), 3);

    expect(og.jsonLd).not.toHaveProperty('comment');
    expect(counters(og).CommentAction).toBe(3);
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
});
