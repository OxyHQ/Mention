import { createHash } from 'node:crypto';
import { userSettings } from '../../db/schema/userProfile';
import { adultSafetyFixture } from '../helpers/adultSafety';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * `GET /posts/:id/likes`, `GET /posts/saved` and `GET /posts/bookmarks/folders`
 * — the three readers that moved off the legacy ODM in the batch-7 port and that
 * nothing in the suite exercised afterwards.
 *
 * They are grouped in one file because they share a subject: each one asks the
 * database a question whose WRONG answer is a plausible right answer. None of
 * the three can fail loudly.
 *
 *  - `getPostLikes` pages a keyset. A broken bound does not error; it repeats or
 *    skips a row at the page edge, which reads as a ranking quirk.
 *  - `getBookmarkFolders` filters `IS NOT NULL`. The literal legacy-store translation
 *    (`folder <> null`) evaluates to NULL for every row and returns an EMPTY
 *    list for everyone — a result, not an error.
 *  - `getSavedPosts` escapes an `ILIKE` term. An unescaped `%` matches every
 *    saved post, which looks like a generous search rather than a broken one.
 *
 * ## Why the assertions are all about rows
 *
 * There is nothing else left to assert on. The legacy-ODM models are gone from
 * `controllers/posts/`, so there is no filter object to inspect and no `find`
 * to count — and that is the point, because a filter assertion could not have
 * distinguished any of the three failures above from correct behaviour anyway.
 * Everything below seeds rows that must match next to rows that must not.
 *
 * Oxy identity resolution and post hydration stay mocked: they are the network
 * boundary and a separate service respectively, and neither decides WHICH rows
 * come back, which is the whole question here.
 */

vi.mock('../../runtime/socketServer', () => ({
  getRuntimeSocketServer: () => undefined,
}));

const hoisted = vi.hoisted(() => ({
  createScopedOxyClient: vi.fn(() => ({})),
  resolveUserSummaries: vi.fn(),
  /** Posts the read gate refuses the viewer: hydration drops them, the id gate says no. */
  unreadableIds: new Set<string>(),
}));

vi.mock('../../services/posts/access/postReadAccess', () => ({
  canRequestReadPost: vi.fn(
    async (_req: unknown, postId: string) => !hoisted.unreadableIds.has(postId),
  ),
}));

vi.mock('../../utils/oxyHelpers', () => ({
  createScopedOxyClient: hoisted.createScopedOxyClient,
  getServiceOxyClient: () => ({
    safety: adultSafetyFixture(),
    getUserById: vi.fn(),
    getUsersByIds: vi.fn(async () => []),
  }),
  // `getSavedPosts` hands hydration a way to resolve the viewer's channels,
  // because bookmarks are selected by id alone and can therefore hold a post the
  // ACL withholds. Irrelevant to the SELECTION this suite is about — hydration
  // is a passthrough here — but the export has to exist or the route throws.
  callerOxyUser: () => undefined,
  callerAccountAccess: () => undefined,
}));

vi.mock('../../services/posts/PostHydrationService', () => ({
  // Passthrough: the SELECTION is the subject, and it has already happened by
  // the time hydration runs.
  postHydrationService: {
    hydratePosts: vi.fn(async (records: Array<{ id: string }>) =>
      records.filter((record) => !hoisted.unreadableIds.has(record.id)),
    ),
  },
  resolveUserSummaries: hoisted.resolveUserSummaries,
  degradedActorSummary: (id: string) => ({
    id,
    username: '',
    name: { displayName: 'Unknown user' },
  }),
}));

import { and, eq, inArray } from 'drizzle-orm';
import { closePostgres, connectPostgres, getDb } from '../../db/postgres';
import { bookmarkFolders, bookmarks, likes } from '../../db/schema/engagement';
import { clearServiceScope, seedPost, serviceScope } from '../helpers/serviceFixtures';
import {
  createBookmarkFolder,
  getBookmarkFolders,
  getSavedPosts,
  savePost,
} from '../../controllers/posts/bookmarks';
import { likePost } from '../../controllers/posts/likes';
import { getPostLikes, getPostReposts } from '../../controllers/posts/engagementLists';
import type { PostRecord, PostRecordInput } from '../../db/posts/postRecord';
import { PostType } from '@mention/shared-types';

const scope = serviceScope('post-likes-bookmarks');
const VIEWER = scope.user('viewer');

/**
 * A liker's id in the shape a real Oxy account id has (24-hex). The likers list
 * pages on `(created_at, user_id)`, and a cursor only carries a live entity id,
 * so a namespaced label like `scope.user()` cannot stand in for one here.
 */
const liker = (label: string): string =>
  createHash('sha1').update(scope.user(label)).digest('hex').slice(0, 24);

function buildRequest(overrides: Record<string, unknown> = {}) {
  if (overrides.user) overrides = { accessToken: 'test-viewer-session', ...overrides };
  return {
    params: {},
    query: {},
    headers: {},
    acceptsLanguages: () => [] as string[],
    ...overrides,
  };
}

function buildResponse() {
  const captured: { status?: number; body?: unknown } = {};
  const res = {
    status(code: number) {
      captured.status = code;
      return this;
    },
    json(body: unknown) {
      captured.body = body;
      return this;
    },
  };
  return { res, captured };
}

/** Resolve these ids to canonical Oxy summaries; anything else stays degraded. */
function resolveSummaries(ids: string[]): void {
  hoisted.resolveUserSummaries.mockResolvedValue(
    new Map(ids.map((id) => [id, { user: { id, username: id, name: { displayName: id } } }])),
  );
}

beforeAll(async () => {
  await connectPostgres();
});

beforeEach(async () => {
  vi.clearAllMocks();
  hoisted.unreadableIds.clear();
  await clearServiceScope(scope);
  hoisted.createScopedOxyClient.mockReturnValue({
    privacy: { blocked: async () => [], restricted: async () => [] },
  });
  hoisted.resolveUserSummaries.mockResolvedValue(new Map());
});

afterEach(async () => {
  await getDb()
    .delete(userSettings)
    .where(
      inArray(
        userSettings.oxyUserId,
        ['liker-a', 'liker-b', 'liker-c', 'tied-a', 'tied-b', 'tied-c'].map(liker),
      ),
    );
  // Both tables are `ON DELETE CASCADE` to `posts.id`, so clearing the scope
  // takes them with it. Ordering note for anyone extending this file: the clear
  // runs in `afterEach` and NOT from any seed helper, so a row seeded inside a
  // test is still there when the assertion runs — batch 6's `clearFederationScope`
  // is reachable from a seed helper and does not have that property, which cost
  // a session convinced a predicate was broken when the rows were simply gone.
  await clearServiceScope(scope);
});

afterAll(async () => {
  await closePostgres();
});

describe('getPostLikes — the (created_at DESC, user_id DESC) keyset', () => {
  /**
   * Three likes on one post, each a second apart, newest last.
   *
   * Returned newest-first, which is the order the endpoint pages in.
   */
  async function seedThreeLikes(): Promise<{ post: PostRecord; newestFirst: string[] }> {
    const post = await seedPost(scope, { oxyUserId: scope.user('author') });
    const base = Date.parse('2026-07-01T12:00:00.000Z');
    const users = ['liker-a', 'liker-b', 'liker-c'].map(liker);
    await getDb()
      .insert(userSettings)
      .values(users.map((oxyUserId) => ({ oxyUserId, privacyShowLikes: true })))
      .onConflictDoNothing();
    for (const [index, userId] of users.entries()) {
      await getDb()
        .insert(likes)
        .values({ userId, postId: post.id, value: 1, createdAt: new Date(base + index * 1000) });
    }
    await getDb()
      .insert(userSettings)
      .values(users.map((oxyUserId) => ({ oxyUserId, privacyShowLikes: true })))
      .onConflictDoNothing();
    resolveSummaries(users);
    return { post, newestFirst: [...users].reverse() };
  }

  async function page(postId: string, cursor?: string) {
    const { res, captured } = buildResponse();
    await getPostLikes(
      buildRequest({
        params: { id: postId },
        query: { limit: '2', ...(cursor ? { cursor } : {}) },
      }) as never,
      res as never,
    );
    return captured.body as {
      users: Array<{ id: string }>;
      hasMore: boolean;
      nextCursor?: string;
      totalCount: number;
    };
  }

  it('pages without repeating or skipping a liker', async () => {
    const { post, newestFirst } = await seedThreeLikes();

    const first = await page(post.id);
    expect(first.users.map((user) => user.id)).toEqual(newestFirst.slice(0, 2));
    expect(first.hasMore).toBe(true);
    expect(first.totalCount).toBe(2);
    // `"<ms>:<id>"` — the timestamp is what makes the bound chronological, and a
    // cursor that lost it would fall back to an id-only bound over a `text`
    // primary key holding two interleaved id spaces.
    expect(first.nextCursor).toMatch(/^\d+:[^:]+$/);

    const second = await page(post.id, first.nextCursor);
    expect(second.users.map((user) => user.id)).toEqual(newestFirst.slice(2));
    expect(second.hasMore).toBe(false);
    expect(second.nextCursor).toBeUndefined();

    // The union is the whole set exactly once — the property a broken keyset
    // breaks in either direction (a repeat or a hole).
    const seen = [...first.users, ...second.users].map((user) => user.id);
    expect(seen).toEqual(newestFirst);
    expect(new Set(seen).size).toBe(seen.length);
  });

  it('pages past a bridged like whose id is an AT-URI, not an entity id', async () => {
    // A bridged Bluesky like keeps its AT-URI as `likes.id`; the page's last row
    // is one, and the cursor must still be minted and honoured.
    const { post, newestFirst } = await seedThreeLikes();
    await getDb()
      .update(likes)
      .set({ id: 'at://did:plc:abc/app.bsky.feed.like/3mzlkh6j5em27' })
      .where(and(eq(likes.postId, post.id), eq(likes.userId, newestFirst[1])));

    const first = await page(post.id);
    expect(first.nextCursor).toBeDefined();
    const second = await page(post.id, first.nextCursor);
    expect([...first.users, ...second.users].map((user) => user.id)).toEqual(newestFirst);
  });

  it('pages likers that share a created_at, where only the user-id tiebreak separates them', async () => {
    /**
     * The case a wall-clock seed cannot produce and the previous probe missed.
     *
     * `created_at` defaults to `now()`, which is `transaction_timestamp()` — so
     * three inserts in ONE transaction share the timestamp to the microsecond.
     * The `lt(createdAt, boundary)` arm of the keyset then excludes all three,
     * and the ONLY thing that advances the page is
     * `createdAt = boundary AND id < cursorId`. Drop that arm and page two comes
     * back empty while `hasMore` was true — an infinite scroll that never ends.
     */
    const post = await seedPost(scope, { oxyUserId: scope.user('author') });
    const users = ['tied-a', 'tied-b', 'tied-c'].map(liker);
    await getDb().transaction(async (tx) => {
      for (const userId of users) {
        await tx.insert(likes).values({ userId, postId: post.id, value: 1 });
      }
    });
    await getDb()
      .insert(userSettings)
      .values(users.map((oxyUserId) => ({ oxyUserId, privacyShowLikes: true })))
      .onConflictDoNothing();
    resolveSummaries(users);

    const stamps = await getDb()
      .select({ createdAt: likes.createdAt })
      .from(likes)
      .where(eq(likes.postId, post.id));
    // The premise of the test, asserted rather than assumed: one distinct
    // timestamp across all three rows.
    expect(new Set(stamps.map((row) => row.createdAt.getTime())).size).toBe(1);

    const first = await page(post.id);
    expect(first.users).toHaveLength(2);
    expect(first.hasMore).toBe(true);

    const second = await page(post.id, first.nextCursor);
    expect(second.users).toHaveLength(1);

    const seen = [...first.users, ...second.users].map((user) => user.id);
    expect(new Set(seen).size).toBe(3);
    expect([...seen].sort()).toEqual([...users].sort());
  });

  it('lists every like, whatever the liker’s profile Likes setting, never a stored downvote', async () => {
    // `privacy.showLikes` hides a person's profile Likes tab, not their like on
    // a post: with it off (the default, and a missing settings row) the like is
    // still listed, so the list agrees with the post's counter.
    const { post, newestFirst } = await seedThreeLikes();
    await getDb().update(likes).set({ value: -1 }).where(eq(likes.userId, newestFirst[0]));
    await getDb()
      .update(userSettings)
      .set({ privacyShowLikes: false })
      .where(eq(userSettings.oxyUserId, newestFirst[1]));
    await getDb().delete(userSettings).where(eq(userSettings.oxyUserId, newestFirst[2]));
    expect((await page(post.id)).users.map((user) => user.id)).toEqual(newestFirst.slice(1));
  });

  it('lists only public published boosts, never draft or private reposts', async () => {
    const post = await seedPost(scope, { oxyUserId: scope.user('author') });
    for (const [label, status, visibility] of [
      ['public', 'published', 'public'],
      ['draft', 'draft', 'public'],
      ['private', 'published', 'private'],
    ] as const)
      await seedPost(scope, {
        oxyUserId: scope.user(label),
        type: 'boost',
        boostOf: post.id,
        status,
        visibility,
      });
    resolveSummaries([scope.user('public'), scope.user('draft'), scope.user('private')]);
    const { res, captured } = buildResponse();
    await getPostReposts(buildRequest({ params: { id: post.id } }) as never, res as never);
    expect(captured.body).toMatchObject({ users: [{ id: scope.user('public') }], hasMore: false });
  });

  it('counts only the likes on THIS post', async () => {
    const { post } = await seedThreeLikes();
    const other = await seedPost(scope, { oxyUserId: scope.user('author') });
    await getDb()
      .insert(likes)
      .values({ userId: scope.user('elsewhere'), postId: other.id, value: 1 });

    const { res, captured } = buildResponse();
    await getPostLikes(buildRequest({ params: { id: post.id }, query: {} }) as never, res as never);

    const body = captured.body as { users: Array<{ id: string }> };
    expect(body.users.map((user) => user.id)).not.toContain(scope.user('elsewhere'));
    expect(body.users).toHaveLength(3);
  });

  it('rejects a missing post id', async () => {
    const { res, captured } = buildResponse();
    await getPostLikes(buildRequest({ params: { id: '' } }) as never, res as never);
    expect(captured.status).toBe(400);
  });

  it('resets to page one on a malformed cursor rather than serving nothing', async () => {
    // A cursor is an opaque token the server minted. A malformed one is a client
    // bug or a rollback artefact, and the honest answer is the first page — not
    // an empty one, which would look like "you have reached the end".
    const { post, newestFirst } = await seedThreeLikes();

    const body = await page(post.id, 'not-a-cursor');

    expect(body.users.map((user) => user.id)).toEqual(newestFirst.slice(0, 2));
  });
});

describe('getBookmarkFolders', () => {
  async function seedBookmark(folder: string | null, userId = VIEWER): Promise<void> {
    const post = await seedPost(scope, { oxyUserId: scope.user('author') });
    if (folder)
      await getDb().insert(bookmarkFolders).values({ userId, name: folder }).onConflictDoNothing();
    await getDb().insert(bookmarks).values({ userId, postId: post.id, folder });
  }

  async function folders(userId = VIEWER): Promise<string[]> {
    const { res, captured } = buildResponse();
    await getBookmarkFolders(buildRequest({ user: { id: userId } }) as never, res as never);
    return (captured.body as { folders: string[] }).folders;
  }

  it('lists named folders and omits the unfiled (NULL) ones', async () => {
    await seedBookmark('reading');
    await seedBookmark(null);

    // `folder <> null` — the literal translation of the legacy store's `$ne: null` — is
    // NULL for every row and returns `[]` here. That is a WRONG RESULT, not an
    // error, so this row assertion is the only signal there is.
    expect(await folders()).toEqual(['reading']);
  });

  it('returns each folder ONCE however many bookmarks it holds', async () => {
    await seedBookmark('reading');
    await seedBookmark('reading');
    await seedBookmark('recipes');

    expect([...(await folders())].sort()).toEqual(['reading', 'recipes']);
  });

  it('lists a folder that holds no bookmark yet', async () => {
    // OxyHQ/Mention#1124: an empty folder is a folder. It used to exist only as
    // a value on some bookmark, so it could not be listed until one was filed.
    await getDb().insert(bookmarkFolders).values({ userId: VIEWER, name: 'empty' });

    expect(await folders()).toEqual(['empty']);
  });

  it('never leaks another account’s folders', async () => {
    await seedBookmark('mine');
    await seedBookmark('theirs', scope.user('someone-else'));

    expect(await folders()).toEqual(['mine']);
  });

  it('answers an unauthenticated caller with 401', async () => {
    const { res, captured } = buildResponse();
    await getBookmarkFolders(buildRequest() as never, res as never);
    expect(captured.status).toBe(401);
  });
});

describe('createBookmarkFolder', () => {
  async function create(body: unknown, user: unknown = { id: VIEWER }) {
    const { res, captured } = buildResponse();
    await createBookmarkFolder(
      buildRequest({ accessToken: 'test-viewer-session', user, body }) as never,
      res as never,
    );
    return captured;
  }

  it('creates an empty folder that the folder list then holds', async () => {
    const created = await create({ name: 'QA-empty-20260925' });
    expect(created).toEqual({ status: 201, body: { folder: 'QA-empty-20260925' } });

    const { res, captured } = buildResponse();
    await getBookmarkFolders(buildRequest({ user: { id: VIEWER } }) as never, res as never);
    expect((captured.body as { folders: string[] }).folders).toEqual(['QA-empty-20260925']);
  });

  it('answers a blank name with 400', async () => {
    expect((await create({ name: '  ' })).status).toBe(400);
    expect((await create({})).status).toBe(400);
  });

  it('answers an unauthenticated caller with 401', async () => {
    expect((await create({ name: 'x' }, null)).status).toBe(401);
  });
});

describe('getSavedPosts', () => {
  /** Save a post carrying `text`, optionally into a folder. */
  async function seedSaved(
    text: string,
    folder: string | null = null,
    overrides: Partial<PostRecordInput> = {},
  ): Promise<PostRecord> {
    const post = await seedPost(scope, {
      oxyUserId: scope.user('author'),
      content: { variants: [{ source: 'author', text, tag: 'en' }] },
      ...overrides,
    });
    if (folder)
      await getDb()
        .insert(bookmarkFolders)
        .values({ userId: VIEWER, name: folder })
        .onConflictDoNothing();
    await getDb().insert(bookmarks).values({ userId: VIEWER, postId: post.id, folder });
    return post;
  }

  async function saved(query: Record<string, string> = {}): Promise<string[]> {
    const { res, captured } = buildResponse();
    await getSavedPosts(
      buildRequest({ accessToken: 'test-viewer-session', user: { id: VIEWER }, query }) as never,
      res as never,
    );
    const body = captured.body as { posts: Array<{ id: string }> };
    return body.posts.map((post) => post.id);
  }

  it('returns the viewer’s saved posts and nobody else’s', async () => {
    const mine = await seedSaved('a post I saved');
    const theirs = await seedPost(scope, { oxyUserId: scope.user('author') });
    await getDb()
      .insert(bookmarks)
      .values({ userId: scope.user('someone-else'), postId: theirs.id, folder: null });

    expect(await saved()).toEqual([mine.id]);
  });

  it('filters by folder', async () => {
    const filed = await seedSaved('filed under reading', 'reading');
    await seedSaved('unfiled');

    expect(await saved({ folder: 'reading' })).toEqual([filed.id]);
  });

  it('narrows to the saved videos with videos=true, in a folder too: top level, no repost', async () => {
    const filedVideo = await seedSaved('a filed video', 'trips', { type: PostType.VIDEO });
    await seedSaved('a filed text post', 'trips');
    const unfiledVideo = await seedSaved('an unfiled video', null, { type: PostType.VIDEO });
    // A saved reply that is a video is no video of the list: a reply is never a list's video.
    await seedSaved('a video reply', 'trips', {
      type: PostType.VIDEO,
      parentPostId: filedVideo.id,
    });

    expect(await saved({ folder: 'trips', videos: 'true' })).toEqual([filedVideo.id]);
    expect((await saved({ videos: 'true' })).sort()).toEqual(
      [filedVideo.id, unfiledVideo.id].sort(),
    );
    // Anything but `true` leaves the list whole.
    expect(await saved({ folder: 'trips', videos: 'false' })).toHaveLength(3);
  });

  it('searches the renditions, so a saved post matches by ANY language its author wrote', async () => {
    // The body lives only in `post_content_variants`, one row per language — so
    // a search that only looked at the primary rendition would miss a post the
    // viewer saved for its Spanish text.
    const post = await seedPost(scope, {
      oxyUserId: scope.user('author'),
      content: {
        variants: [
          { source: 'author', tag: 'en', text: 'a note about gardening' },
          { source: 'author', tag: 'es', text: 'una nota sobre jardinería' },
        ],
      },
    });
    await getDb().insert(bookmarks).values({ userId: VIEWER, postId: post.id, folder: null });
    await seedSaved('something else entirely');

    expect(await saved({ search: 'jardiner' })).toEqual([post.id]);
  });

  it('matches case-insensitively', async () => {
    const post = await seedSaved('A Note About Gardening');
    await seedSaved('something else entirely');

    expect(await saved({ search: 'gardening' })).toEqual([post.id]);
  });

  it('ignores accents in the body and in the term', async () => {
    const accented = await seedSaved('una charla con Facu Díaz');
    const plain = await seedSaved('facu diaz otra vez');
    await seedSaved('something else entirely');

    for (const search of ['facu diaz', 'Facu Díaz', '𝐅𝐚𝐜𝐮 𝐃𝐢𝐚𝐳']) {
      expect((await saved({ search })).sort()).toEqual([accented.id, plain.id].sort());
    }
  });

  it('treats % in a search term as a literal wildcard-free character', async () => {
    // `%` is `ILIKE`'s multi-character wildcard, so an unescaped term spans
    // anything between its two halves.
    //
    // The term is `50%off` and NOT `100%`, and that difference is the whole
    // test. A TRAILING `%` is indistinguishable: `%100%%` and `%100\%%` match
    // exactly the same posts, so a `100%` search passes whether or not the
    // escaping exists — the first draft of this case did use `100%`, and
    // mutation-testing showed it stayed green with the escape removed. With the
    // `%` in the MIDDLE, the unescaped form also matches the "50 percent off"
    // decoy and the escaped form does not.
    const literal = await seedSaved('the sale is 50%off today');
    await seedSaved('the sale is 50 percent off today');

    expect(await saved({ search: '50%off' })).toEqual([literal.id]);
  });

  it('treats _ in a search term as a literal, not as "any single character"', async () => {
    // The wildcard that is easy to forget, because a term containing it still
    // returns SOMETHING: `a_b` unescaped matches `axb` too.
    const literal = await seedSaved('the file is named a_b today');
    await seedSaved('the file is named axb today');

    expect(await saved({ search: 'a_b' })).toEqual([literal.id]);
  });

  it('treats a backslash in a search term as a literal', async () => {
    // The escape character itself. Escaping `%` and `_` while leaving `\` alone
    // makes a term ending in a backslash escape the wildcard the code just
    // added, which is a syntax error rather than a wrong result.
    const literal = await seedSaved('the path is C:\\Users today');
    await seedSaved('no path here at all');

    expect(await saved({ search: 'C:\\Users' })).toEqual([literal.id]);
  });

  it('pages over readable saved posts only, by cursor and by page', async () => {
    // A bookmark can outlive the right to read its post. It must neither shift
    // the pages nor show through `hasMore`, or `search` probes its text.
    const save = async (text: string, createdAt: string) => {
      const post = await seedPost(scope, {
        oxyUserId: scope.user('author'),
        createdAt: new Date(createdAt),
        content: { variants: [{ source: 'author', text, tag: 'en' }] },
      });
      await getDb().insert(bookmarks).values({ userId: VIEWER, postId: post.id, folder: null });
      return post;
    };
    const newest = await save('secret one', '2026-05-03T00:00:00.000Z');
    const hidden = await save('secret hidden', '2026-05-02T00:00:00.000Z');
    const oldest = await save('secret two', '2026-05-01T00:00:00.000Z');
    hoisted.unreadableIds.add(hidden.id);

    const page = async (query: Record<string, string>) => {
      const { res, captured } = buildResponse();
      await getSavedPosts(
        buildRequest({
          user: { id: VIEWER },
          query: { search: 'secret', limit: '1', ...query },
        }) as never,
        res as never,
      );
      const body = captured.body as {
        posts: Array<{ id: string }>;
        hasMore: boolean;
        nextCursor?: string;
      };
      return {
        ids: body.posts.map((post) => post.id),
        hasMore: body.hasMore,
        nextCursor: body.nextCursor,
      };
    };

    const first = await page({});
    expect(first).toMatchObject({ ids: [newest.id], hasMore: true });
    expect(await page({ cursor: first.nextCursor as string })).toEqual({
      ids: [oldest.id],
      hasMore: false,
      nextCursor: undefined,
    });
    expect(await page({ page: '2' })).toMatchObject({ ids: [oldest.id], hasMore: false });
    expect(await page({ search: 'hidden' })).toMatchObject({ ids: [], hasMore: false });
  });

  it('answers an unauthenticated caller with 401', async () => {
    const { res, captured } = buildResponse();
    await getSavedPosts(buildRequest({ query: {} }) as never, res as never);
    expect(captured.status).toBe(401);
  });

  it('returns an empty page rather than every post when the viewer has saved nothing', async () => {
    // This endpoint deliberately does NOT filter by visibility — a viewer may see
    // their own saved private posts — so the id list is the ONLY thing standing
    // between an empty bookmark table and every post in the database.
    //
    // What guarantees it is worth stating precisely, because the obvious answer
    // is wrong. It is NOT the `postIds.length === 0` short-circuit in the
    // controller: removing that leaves this test green, verified by mutation.
    // Drizzle 0.45 renders `inArray(col, [])` as the literal `false`, so the
    // query already matches nothing and the short-circuit is a saved round trip
    // rather than a correctness guard. The property under test is therefore the
    // PREDICATE, and it is pinned here because a hand-written SQL fragment — or a
    // drizzle whose empty-`IN` rendering changes — would turn "no bookmarks" into
    // "no predicate" silently.
    await seedPost(scope, { oxyUserId: scope.user('author') });

    expect(await saved()).toEqual([]);
  });
});

describe('like and save answer through the read gate', () => {
  async function act(handler: typeof likePost, postId: string, body: object = {}) {
    const { res, captured } = buildResponse();
    await handler(
      buildRequest({ user: { id: VIEWER }, params: { id: postId }, body }) as never,
      res as never,
    );
    return captured;
  }

  it('refuses the downvote an app shipped before it was retired sends, and writes nothing', async () => {
    const post = await seedPost(scope, { oxyUserId: scope.user('author') });

    expect(await act(likePost, post.id, { value: -1 })).toMatchObject({
      status: 400,
      body: { message: 'Mention has no downvote' },
    });
    expect(await getDb().select().from(likes).where(eq(likes.postId, post.id))).toEqual([]);
    expect((await act(likePost, post.id, { value: 1 })).body).toMatchObject({ liked: true });
  });

  it('answers an unreadable post exactly as a missing one, and writes nothing', async () => {
    const post = await seedPost(scope, { oxyUserId: scope.user('author') });
    hoisted.unreadableIds.add(post.id);

    for (const handler of [likePost, savePost]) {
      const missing = await act(handler, `${post.id}-missing`);
      const unreadable = await act(handler, post.id);
      expect(unreadable).toEqual(missing);
      expect(unreadable.status).toBe(404);
    }
    expect(await getDb().select().from(likes).where(eq(likes.postId, post.id))).toEqual([]);
    expect(await getDb().select().from(bookmarks).where(eq(bookmarks.postId, post.id))).toEqual([]);
  });

  it('answers with the counts the author lets anyone see', async () => {
    const author = scope.user('liker-a');
    const post = await seedPost(scope, { oxyUserId: author });
    await getDb()
      .insert(userSettings)
      .values({ oxyUserId: author, privacyHideLikeCounts: true, privacyHideSaveCounts: true });

    expect((await act(likePost, post.id)).body).toMatchObject({ likesCount: null });
    expect((await act(savePost, post.id)).body).toMatchObject({ savesCount: null });
  });
});
