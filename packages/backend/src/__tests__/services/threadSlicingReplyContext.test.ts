import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { PostVisibility } from '@mention/shared-types';

/**
 * What thread slicing OWNS for a reply, and the two post-shaped invariants its
 * own queries carry.
 *
 * OWNS: tagging the slice `replyContext` and PREPENDING the parent post so the
 * pair renders as one connected thread. Nothing else can do that — it is a
 * decision about the shape of the page.
 *
 * DOES NOT OWN: whom the reply answers. That is `post.replyContext.parentAuthor`,
 * filled by `PostHydrationService` for every post on every surface. The slicer
 * used to resolve parent authors too, which made the "Replying to @…" header
 * reachable ONLY through a slice — so it never appeared on the feeds whose
 * definition does not opt into reply slicing, nor on the response paths that
 * emit no slices at all, nor on the screens that render a bare post. Two
 * carriers for one fact, and only one of them reached most of the app.
 *
 * The reason is still emitted when no parent can be prepended, because the
 * `hideReplies` tuner filters on it.
 *
 * ## What changed with the Postgres port
 *
 * `fetchParentPosts` and `fetchThreadChildren` are real SQL now, and the suite
 * no longer stubs `models/Post`. That matters for more than tidiness: the old
 * self-thread test asserted the shape of the legacy-store filter the slicer BUILT
 * (`parentPostId: { $ne: null, $exists: true }`), which cannot distinguish a
 * correct query from one that matches nothing — and this particular clause is
 * the one that does NOT translate literally, because the legacy store's `$ne: null` also
 * matches a missing field while SQL's `<> NULL` is NULL and matches no row at
 * all. The rewrite seeds real children and asserts WHICH ones came back.
 *
 */

const { resolveUserSummaries } = vi.hoisted(() => ({ resolveUserSummaries: vi.fn() }));

// Mock only the boundary the slicer depends on. `resolveUserSummaries` is the
// canonical, batched/Redis-cached author resolver exported by
// PostHydrationService.
vi.mock('../../services/posts/PostHydrationService', () => ({
  resolveUserSummaries: (...args: unknown[]) => resolveUserSummaries(...args),
}));

import { deletePostRecord, loadPostRecord } from '../../db/posts/postRepository';
import { closePostgres, connectPostgres } from '../../db/postgres';
import { clearServiceScope, seedPost, serviceScope } from '../helpers/serviceFixtures';
import { threadSlicingService } from '../../services/posts/ThreadSlicingService';
import type { PostRecord } from '../../db/posts/postRecord';

const scope = serviceScope('thread-slicing-reply-context');
const PARENT_AUTHOR_ID = scope.user('parent-author');
const REPLY_AUTHOR_ID = scope.user('reply-author');

beforeAll(async () => {
  await connectPostgres();
});

beforeEach(async () => {
  vi.clearAllMocks();
  await clearServiceScope(scope);
  resolveUserSummaries.mockResolvedValue(new Map());
});

afterEach(async () => {
  await clearServiceScope(scope);
});

afterAll(async () => {
  await closePostgres();
});

/** Seed a published, public parent owned by `PARENT_AUTHOR_ID`. */
function seedParent(text: string, oxyUserId = PARENT_AUTHOR_ID): Promise<PostRecord> {
  return seedPost(scope, {
    oxyUserId,
    content: { variants: [{ source: 'author', text, tag: 'en' }] },
  });
}

/** Seed a published, public reply to `parentId`. */
function seedReply(parentId: string, text: string): Promise<PostRecord> {
  return seedPost(scope, {
    oxyUserId: REPLY_AUTHOR_ID,
    parentPostId: parentId,
    content: { variants: [{ source: 'author', text, tag: 'en' }] },
  });
}

describe('ThreadSlicingService reply-context slices', () => {
  it('prepends the parent post and carries an author-free reason', async () => {
    const parent = await seedParent('parent body');
    const reply = await seedReply(parent.id, 'a reply');

    // Only the REPLY is a feed candidate — the parent has to be fetched.
    const { slices } = await threadSlicingService.sliceFeed([reply], {
      enableThreadGrouping: false,
      enableReplyContext: true,
      maxSliceSize: 3,
    });

    const replyContextSlice = slices.find((s) => s.reason?.type === 'replyContext');
    expect(replyContextSlice).toBeDefined();
    // The parent POST itself came out of the database and was prepended: that is
    // the whole of what slicing contributes here.
    expect(replyContextSlice?._sliceKey).toBe(`${parent.id}+${reply.id}`);
    expect(replyContextSlice?.reason).toEqual({ type: 'replyContext' });

    // The header's author is hydration's job now, so the slicer must not reach
    // for the identity resolver at all — a second resolution here is the
    // duplicate carrier this split removed.
    expect(resolveUserSummaries).not.toHaveBeenCalled();
  });

  it('prepends the parent of EVERY reply on the page, not just the first', async () => {
    /**
     * Two replies to two DIFFERENT parents is the smallest case that shows a
     * fetched parent arriving without a usable `id`: `_sliceKey` would read
     * `"undefined+<reply>"`, `additionalPostIds` would hand hydration an
     * `undefined` id, and — because the `seenPostIds` guard then dedupes BOTH
     * parents against the single key `undefined` — the second reply silently
     * loses its "Replying to" context.
     */
    const firstParent = await seedParent('first parent');
    const secondParent = await seedParent('second parent', scope.user('second-parent-author'));
    const firstReply = await seedReply(firstParent.id, 'first reply');
    const secondReply = await seedReply(secondParent.id, 'second reply');

    const { slices, additionalPostIds } = await threadSlicingService.sliceFeed(
      [firstReply, secondReply],
      { enableThreadGrouping: false, enableReplyContext: true, maxSliceSize: 3 },
    );

    expect(slices.map((slice) => slice._sliceKey)).toEqual([
      `${firstParent.id}+${firstReply.id}`,
      `${secondParent.id}+${secondReply.id}`,
    ]);
    expect([...additionalPostIds].sort()).toEqual([firstParent.id, secondParent.id].sort());
  });

  it('never emits an unpublished parent as reply context', async () => {
    // A reply-context parent is injected into whatever feed the reply landed in,
    // so it must clear the same publication bar as every feed candidate. The
    // reply itself stays published — only the parent is a draft.
    const parent = await seedPost(scope, {
      oxyUserId: PARENT_AUTHOR_ID,
      status: 'draft',
      content: { variants: [{ source: 'author', text: 'the unpublished parent body', tag: 'en' }] },
    });
    const reply = await seedReply(parent.id, 'a public reply');

    const { slices, additionalPostIds } = await threadSlicingService.sliceFeed([reply], {
      enableThreadGrouping: false,
      enableReplyContext: true,
      maxSliceSize: 3,
    });

    expect(slices.map((slice) => slice._sliceKey)).toEqual([reply.id]);
    expect(additionalPostIds).not.toContain(parent.id);
    // The slice still declares itself a reply — only the parent is withheld.
    expect(slices[0].reason?.type).toBe('replyContext');
  });

  it('injects a FOLLOWERS-ONLY parent, leaving the per-viewer ACL to hydration', async () => {
    // `visibility` is deliberately NOT filtered by the parent query: a
    // followers-only parent that a follower IS entitled to see must still reach
    // them, and hydration re-checks post ACL per viewer. Dropping the
    // publication filter and the visibility filter are two different changes and
    // this pins that only the first one exists.
    const parent = await seedPost(scope, {
      oxyUserId: PARENT_AUTHOR_ID,
      visibility: PostVisibility.FOLLOWERS_ONLY,
      content: { variants: [{ source: 'author', text: 'followers-only parent', tag: 'en' }] },
    });
    const reply = await seedReply(parent.id, 'a reply to it');

    const { slices, additionalPostIds } = await threadSlicingService.sliceFeed([reply], {
      enableThreadGrouping: false,
      enableReplyContext: true,
      maxSliceSize: 3,
    });

    expect(slices.map((slice) => slice._sliceKey)).toEqual([`${parent.id}+${reply.id}`]);
    expect(additionalPostIds).toContain(parent.id);
  });

  it('hands the parent to hydration carrying its status, so the unpublished guard is not inert', async () => {
    // Defence in depth behind the query filter above: hydration re-checks post
    // ACL per viewer, and its unpublished guard reads `post.status ?? 'published'`
    // — a parent that reaches it without the field defaults to published and the
    // guard never fires.
    const parent = await seedParent('parent body');
    const reply = await seedReply(parent.id, 'a reply');

    const { slices } = await threadSlicingService.sliceFeed([reply], {
      enableThreadGrouping: false,
      enableReplyContext: true,
      maxSliceSize: 3,
    });

    const emitted = slices
      .flatMap((slice) => slice.items)
      .map((item) => item.post as unknown as { id: string; status?: string })
      .find((post) => post.id === parent.id);

    expect(emitted).toBeDefined();
    expect(emitted?.status).toBe('published');
  });
});

/**
 * A federated reply is linked into its thread only if the outbox connector can
 * resolve — or bounded-backfill — its parent (`outbox.service.ts`,
 * `if (!link) continue`). When the parent is unreachable the reply is stored
 * with `federation.inReplyTo` intact and `parent_post_id` left NULL.
 *
 * The slicer used to test `post.parentPostId` and therefore classified those as
 * thread ROOTS: no `replyContext` reason, so the renderer's "Replying to" header
 * never fired and the `hideReplies` tuner (which filters on that same reason)
 * never saw them either. A context-free reply — "@someone thank you!" — rendered
 * as an ordinary top-level post.
 */
describe('ThreadSlicingService replies without a local parent link', () => {
  it('tags an unlinked federated reply as replyContext', async () => {
    const reply = await seedPost(scope, {
      oxyUserId: REPLY_AUTHOR_ID,
      // `is_reply` is STORED and is true precisely because `federation.inReplyTo`
      // is the only encoding of the parent this post has.
      federation: { inReplyTo: 'https://remote.example/users/someone/statuses/1' },
      content: { variants: [{ source: 'author', text: '@someone thank you!', tag: 'en' }] },
    });
    expect(reply.isReply).toBe(true);
    expect(reply.parentPostId).toBeNull();

    const { slices } = await threadSlicingService.sliceFeed([reply], {
      enableThreadGrouping: true,
      enableReplyContext: true,
      maxSliceSize: 3,
    });

    expect(slices).toHaveLength(1);
    const reason = slices[0].reason;
    if (reason?.type !== 'replyContext') {
      throw new Error(`expected replyContext reason, got ${String(reason?.type)}`);
    }
    // The slice still declares itself a reply, which is what the hideReplies
    // tuner keys off; the header comes from the post's own `replyContext`, and
    // for this reply it names nobody because there is no local parent to name.
    expect(reason).toEqual({ type: 'replyContext' });
    // The reply is alone in the slice: there is no parent post to prepend.
    expect(slices[0].items).toHaveLength(1);
  });

  it('does not treat an unlinked federated reply as a self-thread root', async () => {
    // A stale/backfilled threadId must not promote a reply to a thread root.
    const root = await seedPost(scope, {
      oxyUserId: REPLY_AUTHOR_ID,
      content: { variants: [{ source: 'author', text: 'thread anchor', tag: 'en' }] },
    });
    const reply = await seedPost(scope, {
      oxyUserId: REPLY_AUTHOR_ID,
      threadId: root.id,
      federation: { inReplyTo: 'https://remote.example/users/someone/statuses/1' },
      content: { variants: [{ source: 'author', text: 'a federated reply', tag: 'en' }] },
    });
    expect(reply.isReply).toBe(true);

    const { slices } = await threadSlicingService.sliceFeed([reply], {
      enableThreadGrouping: true,
      enableReplyContext: true,
      maxSliceSize: 3,
    });

    expect(slices[0].reason?.type).toBe('replyContext');
  });

  it('still tags a reply whose parent was already rendered higher in the page', async () => {
    const parent = await seedParent('parent body');
    const reply = await seedReply(parent.id, 'a reply');

    // Parent first: it is consumed as its own slice, so the reply cannot prepend
    // it again — the case that previously produced an untagged bare slice.
    const { slices } = await threadSlicingService.sliceFeed([parent, reply], {
      enableThreadGrouping: false,
      enableReplyContext: true,
      maxSliceSize: 3,
    });

    expect(slices).toHaveLength(2);
    const replySlice = slices[1];
    const reason = replySlice.reason;
    if (reason?.type !== 'replyContext') {
      throw new Error(`expected replyContext reason, got ${String(reason?.type)}`);
    }
    expect(replySlice.items).toHaveLength(1);
    // The reason survives even though the parent POST cannot be repeated: it is
    // what the hideReplies tuner filters on, and stripping it is what previously
    // made a context-free reply render as an ordinary top-level post.
    expect(reason).toEqual({ type: 'replyContext' });
  });
});

describe('ThreadSlicingService thread children visibility', () => {
  it('groups only the PUBLIC, PUBLISHED, same-author children that carry a parent link', async () => {
    /**
     * Four rejects, one accept, all sharing the root's `thread_id` — the whole
     * `fetchThreadChildren` predicate stated as data rather than as the shape of
     * a query object.
     *
     * The `parent_post_id IS NOT NULL` clause is the one worth the seed: the legacy store's
     * `$ne: null` ALSO matched a missing field, and the literal SQL translation
     * (`<> NULL`) is NULL for every row and returns nothing at all — so a suite
     * that only asserted the filter was built could not tell the correct query
     * from one that un-threads every self-thread in the feed.
     */
    const author = scope.user('thread-author');
    const root = await seedPost(scope, {
      oxyUserId: author,
      content: { variants: [{ source: 'author', text: 'public root', tag: 'en' }] },
    });
    // Anchor the thread on the root's own id, exactly as `createThread` does.
    const rootWithThread = { ...root, threadId: root.id };

    const child = await seedPost(scope, {
      oxyUserId: author,
      parentPostId: root.id,
      threadId: root.id,
      content: { variants: [{ source: 'author', text: 'the one real continuation', tag: 'en' }] },
    });
    await seedPost(scope, {
      oxyUserId: author,
      parentPostId: root.id,
      threadId: root.id,
      status: 'draft',
      content: { variants: [{ source: 'author', text: 'draft continuation', tag: 'en' }] },
    });
    await seedPost(scope, {
      oxyUserId: author,
      parentPostId: root.id,
      threadId: root.id,
      visibility: PostVisibility.FOLLOWERS_ONLY,
      content: { variants: [{ source: 'author', text: 'followers-only continuation', tag: 'en' }] },
    });
    await seedPost(scope, {
      oxyUserId: scope.user('someone-else'),
      parentPostId: root.id,
      threadId: root.id,
      content: {
        variants: [{ source: 'author', text: 'another author in the thread', tag: 'en' }],
      },
    });
    // Same thread, same author, NO parent link — a sibling root, not a
    // continuation. This is the row the `$ne: null` translation gets wrong.
    await seedPost(scope, {
      oxyUserId: author,
      threadId: root.id,
      content: { variants: [{ source: 'author', text: 'parentless same-thread post', tag: 'en' }] },
    });

    const { slices, additionalPostIds } = await threadSlicingService.sliceFeed([rootWithThread], {
      enableThreadGrouping: true,
      enableReplyContext: false,
      maxSliceSize: 3,
    });

    // Exactly one continuation joined the root — not zero (the SQL translation
    // trap) and not four (a predicate that dropped a clause). Asserted on the
    // BODIES rather than on ids, so a failure names the row that leaked in
    // instead of printing two nearly identical uuid concatenations.
    expect(slices).toHaveLength(1);
    expect(
      slices[0].items.map(
        (item) =>
          (item.post as unknown as { content: { variants?: Array<{ text: string }> } }).content
            .variants?.[0]?.text,
      ),
    ).toEqual(['public root', 'the one real continuation']);
    expect(slices[0]._sliceKey).toBe(`${root.id}+${child.id}`);
    expect(slices[0].reason?.type).toBe('selfThread');
    expect(additionalPostIds).toEqual([child.id]);
  });

  it('does not take a reply that lost its parent for the thread root', async () => {
    const author = scope.user('orphan-thread-author');
    const replier = scope.user('orphan-replier');
    const root = await seedPost(scope, { oxyUserId: author });
    const child = await seedPost(scope, {
      oxyUserId: author,
      parentPostId: root.id,
      threadId: root.id,
    });
    const removed = await seedPost(scope, {
      oxyUserId: replier,
      parentPostId: root.id,
      threadId: root.id,
    });
    const reply = await seedPost(scope, {
      oxyUserId: replier,
      parentPostId: removed.id,
      threadId: root.id,
    });
    // `ON DELETE SET NULL`: the reply stays in the thread with no parent.
    await deletePostRecord(removed.id, undefined);
    const orphan = await loadPostRecord(reply.id);
    expect(orphan).toMatchObject({ isReply: true, threadId: root.id });
    expect(orphan?.parentPostId).toBeFalsy();

    // The orphan follows the root on the page: read as a root, its author would
    // replace the thread's and the real continuation would be lost.
    const { slices, additionalPostIds } = await threadSlicingService.sliceFeed(
      [{ ...root, threadId: root.id }, orphan as PostRecord],
      { enableThreadGrouping: true, enableReplyContext: false, maxSliceSize: 3 },
    );

    expect(additionalPostIds).toEqual([child.id]);
    expect(slices[0].reason?.type).toBe('selfThread');
  });

  it('caps a slice at maxSliceSize, fetching no more children than can fit', async () => {
    // `fetchThreadChildren` limits itself to `roots × (maxSliceSize - 1)`, so
    // with one root it never reads a child the slice could not hold. That is why
    // `isIncompleteThread` stays FALSE here even though two continuations were
    // left behind: the flag compares the children it FETCHED against the ones it
    // placed, and those are equal by construction on a single-root page. Pinned
    // as observed behaviour, not endorsed — a caller wanting a truthful "there
    // is more" marker has to overfetch by one.
    const author = scope.user('long-thread-author');
    const root = await seedPost(scope, {
      oxyUserId: author,
      content: { variants: [{ source: 'author', text: 'root of a long thread', tag: 'en' }] },
    });
    for (const n of [1, 2, 3, 4]) {
      await seedPost(scope, {
        oxyUserId: author,
        parentPostId: root.id,
        threadId: root.id,
        content: { variants: [{ source: 'author', text: `continuation ${n}`, tag: 'en' }] },
      });
    }

    const { slices, additionalPostIds } = await threadSlicingService.sliceFeed(
      [{ ...root, threadId: root.id }],
      { enableThreadGrouping: true, enableReplyContext: false, maxSliceSize: 3 },
    );

    expect(slices).toHaveLength(1);
    expect(slices[0].items).toHaveLength(3);
    // Only the two children that fit were read, so only two extra ids are handed
    // to hydration — the cap is enforced at the QUERY, not by trimming after.
    expect(additionalPostIds).toHaveLength(2);
    expect(slices[0].isIncompleteThread).toBe(false);
  });
});
