import { adultSafetyFixture } from '../helpers/adultSafety';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { config } from '../../config';
import { hasMentionPlus } from '../../services/accounts/mentionPlusAccess';
import { mediaMetadataService } from '../../services/media/MediaMetadataService';

vi.mock('../../services/accounts/mentionPlusAccess', () => ({ hasMentionPlus: vi.fn() }));

/**
 * What the author can do to a scheduled THREAD between scheduling it and its
 * publish time — cancel it, and send it early.
 *
 * The chain is the unit for both. Acting on a single row instead produces states
 * nobody asked for: cancelling the root would leave its continuations behind,
 * unpublishable (the claim refuses a post whose parent has not published) and
 * unreadable by anyone, i.e. a silent black hole in the queue rather than a
 * cancellation; publishing one post early would either put a reply on screen
 * ahead of its parent or leave the thread stopping mid-sentence until its
 * original time came round.
 *
 * (Rescheduling is the third such action; it lives with the rest of the edit
 * rules in `updatePostScheduledWindow.test.ts`.)
 */

const hoisted = vi.hoisted(() => ({
  claim: vi.fn(),
  hydratePosts: vi.fn(),
}));

/**
 * The posts are REAL ROWS.
 *
 * The in-memory set this replaces honoured the filters by hand, which is the
 * shape that cannot distinguish a cascade correctly scoped to the caller and to
 * `status: 'scheduled'` from one whose predicate the test's own matcher happened
 * to reproduce. Both handlers here walk the chain through real queries — and the
 * chain walk is where the scoping lives.
 */
vi.mock('../../runtime/socketServer', () => ({ getRuntimeSocketServer: () => undefined }));

vi.mock('../../services/posts/PostCreationService', () => ({
  postCreationService: { claimAndPublishScheduledPost: hoisted.claim },
}));

vi.mock('../../services/posts/PostHydrationService', () => ({
  postHydrationService: { hydratePosts: hoisted.hydratePosts },
  resolveUserSummaries: vi.fn(async () => new Map()),
  degradedActorSummary: (id: string) => ({ id, username: '', name: { displayName: 'Unknown' } }),
}));

vi.mock('../../utils/oxyHelpers', () => ({
  getServiceOxyClient: () => ({ safety: adultSafetyFixture() }),
  createScopedOxyClient: vi.fn(() => ({})),
  callerOxyUser: vi.fn(() => undefined),
  callerAccountAccess: vi.fn(() => undefined),
}));

vi.mock('../../services/posts/PostRecentReplierService', () => ({
  repairRecentRepliersAfterPostDelete: vi.fn(async () => undefined),
}));

vi.mock('../../connectors/outboundFederation', () => ({ federateAsResolvedActor: vi.fn() }));

// No `models/Article` mock: the article row is REAL, and cancelling the thread
// has to remove it through `articles.post_id`'s `ON DELETE CASCADE` rather than
// through a sweep. The stub that used to sit here was never asserted against —
// it existed only to keep the legacy-ODM model out of the way — so once the
// article write path moved to Postgres it proved nothing in either direction.

import { closePostgres, connectPostgres } from '../../db/postgres';
import { findArticleById, insertArticle, newArticleId } from '../../db/posts/articleRepository';
import { claimUnpublishedPost } from '../../db/posts/postRepository';
import {
  clearServiceScope,
  readPost,
  readScopePosts,
  seedPost,
  serviceScope,
} from '../helpers/serviceFixtures';
import { deletePost } from '../../controllers/posts/deletePost';
import {
  publishScheduledPostNow,
  updatePostSchedule,
} from '../../controllers/posts/scheduledPosts';

const scope = serviceScope('scheduled-thread-lifecycle');
const AUTHOR = scope.user('author');
const OTHER = scope.user('someone-else');

/** Label → the id the repository minted, and back, so assertions read as labels. */
let idByLabel: Map<string, string>;
let labelById: Map<string, string>;

/** A future instant, so a seeded scheduled post is never swept as due. */
function later(): Date {
  return new Date(Date.now() + 60 * 60 * 1000);
}

async function row(
  label: string,
  parent: string | null,
  options: { status?: 'scheduled' | 'published'; owner?: string } = {},
): Promise<void> {
  const status = options.status ?? 'scheduled';
  const record = await seedPost(scope, {
    oxyUserId: options.owner ?? AUTHOR,
    status,
    ...(status === 'scheduled' ? { scheduledFor: later() } : {}),
    ...(parent ? { parentPostId: idByLabel.get(parent) } : {}),
  });
  idByLabel.set(label, record.id);
  labelById.set(record.id, label);
}

/** A scheduled thread: root -> c1 -> c2. */
async function seedThread(): Promise<void> {
  await row('root', null);
  await row('c1', 'root');
  await row('c2', 'c1');
}

function buildRequest(id: string, userId: string | undefined = AUTHOR) {
  return {
    accessToken: 'test-viewer-session',
    user: userId ? { id: userId } : undefined,
    params: { id },
    query: {},
    body: {},
    headers: {},
    acceptsLanguages: () => [] as string[],
  };
}

function buildResponse() {
  const payload: { status?: number; value?: Record<string, unknown> } = {};
  const res = {
    set() {
      return this;
    },
    status(code: number) {
      payload.status = code;
      return this;
    },
    json(body: Record<string, unknown>) {
      payload.value = body;
      return this;
    },
  };
  return { res, payload };
}

/** The labels of this suite's posts that still exist, in seeding order. */
async function remainingIds(): Promise<string[]> {
  const rows = await readScopePosts(scope);
  const alive = new Set(rows.map((r) => r.id));
  return [...idByLabel].filter(([, id]) => alive.has(id)).map(([label]) => label);
}

beforeAll(async () => {
  await connectPostgres();
});

afterAll(async () => {
  await closePostgres();
});

beforeEach(() => {
  vi.clearAllMocks();
  idByLabel = new Map();
  labelById = new Map();
  hoisted.hydratePosts.mockImplementation(async (posts: unknown[]) => posts);
  // The claim is the real one's CONTRACT, not its body: flip a still-scheduled
  // post and answer `null` otherwise. Its own transaction is covered by
  // `claimAndPublishScheduledPost.test.ts`; here what matters is which ids the
  // chain walk drives it with, and in what order.
  hoisted.claim.mockImplementation(async ({ postId }: { postId: string }) => {
    const record = await claimUnpublishedPost(postId, undefined);
    return record ? { id: postId } : null;
  });
});

afterEach(async () => {
  config.insights.plusRequired = false;
  config.insights.officialAccountIds.clear();
  vi.restoreAllMocks();
  await clearServiceScope(scope);
});

describe('changing an existing post schedule', () => {
  async function change(id: string, body: Record<string, unknown>, userId = AUTHOR) {
    const { res, payload } = buildResponse();
    await updatePostSchedule({ ...buildRequest(id, userId), body } as never, res as never);
    return payload;
  }

  it('schedules, reschedules and cancels one draft under the same ID without publishing', async () => {
    vi.mocked(hasMentionPlus).mockResolvedValue(true);
    const draft = await seedPost(scope, { oxyUserId: AUTHOR, status: 'draft' });
    const first = later();
    const second = new Date(first.getTime() + 60 * 60 * 1000);

    for (const date of [first, second]) {
      const request = { status: 'scheduled', scheduledFor: date.toISOString() };
      expect((await change(draft.id, request)).value).toEqual({ id: draft.id, ...request });
      expect(await readPost(draft.id)).toMatchObject({ status: 'scheduled', scheduledFor: date });
    }
    expect(await claimUnpublishedPost(draft.id, undefined, 'scheduled', first)).toBeNull();
    expect((await change(draft.id, { status: 'draft' })).value).toEqual({
      id: draft.id,
      status: 'draft',
      scheduledFor: null,
    });
    expect(await readScopePosts(scope)).toMatchObject([
      { id: draft.id, status: 'draft', scheduledFor: null, createdAt: draft.createdAt },
    ]);
    expect((await readPost(draft.id))?.content).toEqual(draft.content);
    expect(hoisted.claim).not.toHaveBeenCalled();
  });

  it('requires Plus to schedule or reschedule and lets Free return a queued post to draft', async () => {
    config.insights.plusRequired = true;
    vi.mocked(hasMentionPlus).mockResolvedValue(false);
    const draft = await seedPost(scope, { oxyUserId: AUTHOR, status: 'draft' });
    const scheduledFor = later().toISOString();
    const schedule = { status: 'scheduled', scheduledFor };

    expect(await change(draft.id, schedule)).toMatchObject({
      status: 403,
      value: { error: { code: 'MENTION_PLUS_REQUIRED' } },
    });
    expect((await readPost(draft.id))?.status).toBe('draft');

    vi.mocked(hasMentionPlus).mockResolvedValueOnce(true);
    expect((await change(draft.id, schedule)).value).toEqual({ id: draft.id, ...schedule });
    expect(hasMentionPlus).toHaveBeenLastCalledWith({ accountId: AUTHOR });

    const laterTime = new Date(Date.parse(scheduledFor) + 60_000).toISOString();
    expect((await change(draft.id, { ...schedule, scheduledFor: laterTime })).status).toBe(403);
    expect((await readPost(draft.id))?.scheduledFor?.toISOString()).toBe(scheduledFor);

    expect((await change(draft.id, { status: 'draft' })).value).toEqual({
      id: draft.id,
      status: 'draft',
      scheduledFor: null,
    });
    expect(hasMentionPlus).toHaveBeenCalledTimes(3);
  });

  it('lets a configured official author schedule without an entitlement request', async () => {
    config.insights.plusRequired = true;
    config.insights.officialAccountIds.add(AUTHOR);
    const draft = await seedPost(scope, { oxyUserId: AUTHOR, status: 'draft' });
    const schedule = { status: 'scheduled', scheduledFor: later().toISOString() };

    expect((await change(draft.id, schedule)).value).toEqual({ id: draft.id, ...schedule });
    expect(hasMentionPlus).not.toHaveBeenCalled();
  });

  it('checks a draft’s video before admitting it to the queue', async () => {
    config.insights.plusRequired = true;
    vi.mocked(hasMentionPlus).mockResolvedValue(true);
    const videoId = 'draft-video';
    const draft = await seedPost(scope, {
      oxyUserId: AUTHOR,
      status: 'draft',
      content: { media: [{ id: videoId, type: 'video' }] },
    });
    vi.spyOn(mediaMetadataService, 'resolveOxyAssets').mockResolvedValue(
      new Map([
        [
          videoId,
          {
            id: videoId,
            sha256: '',
            mime: 'video/mp4',
            size: 2_000,
            status: 'active',
            width: 1920,
            height: 1080,
            durationSec: 1201,
          },
        ],
      ]),
    );

    expect(
      await change(draft.id, { status: 'scheduled', scheduledFor: later().toISOString() }),
    ).toMatchObject({ status: 422, value: { error: { code: 'VIDEO_LIMIT_EXCEEDED' } } });
    expect(await readPost(draft.id)).toMatchObject({ status: 'draft', scheduledFor: null });
  });

  it('moves and cancels an already-scheduled thread together', async () => {
    await seedThread();
    const child = idByLabel.get('c1') as string;
    const newTime = later();
    const scheduled = await change(child, {
      status: 'scheduled',
      scheduledFor: newTime.toISOString(),
    });
    expect(scheduled.value?.id).toBe(child);
    const rows = await readScopePosts(scope);
    expect(rows).toHaveLength(3);
    expect(rows.every((post) => post.scheduledFor?.getTime() === newTime.getTime())).toBe(true);

    await change(child, { status: 'draft' });
    expect(await remainingIds()).toEqual(['root', 'c1', 'c2']);
    expect(
      (await readScopePosts(scope)).every(
        (post) => post.status === 'draft' && post.scheduledFor === null,
      ),
    ).toBe(true);
  });

  it.each([
    { status: 'scheduled' },
    { status: 'scheduled', scheduledFor: '2099-12-01' },
    { status: 'scheduled', scheduledFor: '2099-02-30T09:00:00Z' },
    { status: 'scheduled', scheduledFor: '2000-01-01T00:00:00Z' },
    { status: 'draft', scheduledFor: null },
    { status: 'published' },
  ])('refuses invalid schedule input %j', async (body) => {
    const draft = await seedPost(scope, { oxyUserId: AUTHOR, status: 'draft' });
    expect((await change(draft.id, body)).status).toBe(400);
    expect((await readPost(draft.id))?.status).toBe('draft');
  });

  it('refuses a published post and hides another account’s draft', async () => {
    const published = await seedPost(scope, { oxyUserId: AUTHOR });
    const other = await seedPost(scope, { oxyUserId: OTHER, status: 'draft' });
    const body = { status: 'scheduled', scheduledFor: later().toISOString() };
    expect((await change(published.id, body)).status).toBe(409);
    expect((await change(other.id, body)).status).toBe(404);
    expect((await readPost(published.id))?.status).toBe('published');
    expect((await readPost(other.id))?.status).toBe('draft');
  });
});

describe('cancelling a scheduled thread', () => {
  it('takes the continuations with the root', async () => {
    await seedThread();
    const { res, payload } = buildResponse();

    await deletePost(buildRequest(idByLabel.get('root') as string) as never, res as never);

    expect(payload.value?.message).toBe('Post deleted successfully');
    expect(await remainingIds()).toEqual([]);
  });

  it('cancels only what depends on the post, not what precedes it', async () => {
    await seedThread();
    const { res } = buildResponse();

    await deletePost(buildRequest(idByLabel.get('c1') as string) as never, res as never);

    // `root` published first and is nobody's continuation; `c2` replied to `c1`
    // and cannot exist without it.
    expect(await remainingIds()).toEqual(['root']);
  });

  /**
   * The long-form body goes with the post it belongs to.
   *
   * Nothing sweeps `articles` — `articles.post_id` carries `ON DELETE CASCADE`
   * to `posts.id` and `deletePostRecord` is what fires it. That makes this the
   * only thing standing between a cancelled draft and an article row nobody can
   * reach, so it is asserted rather than assumed: delete the `postId` anchor in
   * `insertArticle`, or the cascade in the schema, and this goes red.
   */
  it('takes the article body with a cancelled thread', async () => {
    await seedThread();
    const rootId = idByLabel.get('root') as string;
    const articleId = newArticleId();
    await insertArticle({
      id: articleId,
      postId: rootId,
      createdBy: AUTHOR,
      title: 'Draft title',
      body: 'Draft body',
    });
    expect(await findArticleById(articleId)).toBeDefined();

    const { res } = buildResponse();
    await deletePost(buildRequest(rootId) as never, res as never);

    expect(await remainingIds()).toEqual([]);
    expect(await findArticleById(articleId)).toBeUndefined();
  });

  it('leaves a lone scheduled post to delete exactly itself', async () => {
    await row('solo', null);
    const { res } = buildResponse();

    await deletePost(buildRequest(idByLabel.get('solo') as string) as never, res as never);

    expect(await remainingIds()).toEqual([]);
  });

  /**
   * CURRENT BEHAVIOUR — NOT A PROPERTY ANYONE CHOSE.
   *
   * Deleting a post deletes every direct reply to it, unscoped by author and
   * unscoped by status. The delete is explicit and deliberate:
   * `posts.parent_post_id` is `ON DELETE SET NULL`, so WITHOUT an
   * explicit delete the replies would survive as orphans PROMOTED TO ROOT POSTS
   * — a new behaviour nobody asked for and strictly worse than either option.
   *
   * The two tests below previously asserted the opposite, and passed ONLY
   * because they mock `repairRecentRepliersAfterPostDelete`, which was the
   * single deleter — so the mock removed the entire mechanism under test. They
   * are honest now, and they disagree with the system.
   *
   * THIS DESTROYS CONTENT THE DELETER DOES NOT OWN. Every comparable platform
   * (X, Bluesky, Mastodon) leaves the reply standing and lets it point at a
   * deleted parent. Changing it is a PRODUCT decision, deliberately NOT made
   * inside a 299-commit migration merge — the one release where a port defect
   * and an intentional edit are indistinguishable, and which a rollback cannot
   * undo because rollback restores the same behaviour.
   *
   * Tracked as task #141. If the answer is "scope it", these assertions flip and
   * `repairDeletedPostProjection` gains an author/status predicate.
   */
  it("deletes a published post's replies too — current behaviour, see #141", async () => {
    await row('published-root', null, { status: 'published' });
    await row('reply', 'published-root', { status: 'published' });
    const { res } = buildResponse();

    await deletePost(
      buildRequest(idByLabel.get('published-root') as string) as never,
      res as never,
    );

    expect(await remainingIds()).toEqual([]);
  });

  it("reaches another author's scheduled reply — current behaviour, see #141", async () => {
    await row('root', null);
    await row('theirs', 'root', { owner: OTHER });
    const { res } = buildResponse();

    await deletePost(buildRequest(idByLabel.get('root') as string) as never, res as never);

    // `theirs` belongs to OTHER. It is removed anyway. That is the finding.
    expect(await remainingIds()).toEqual([]);
  });
});

describe('publishing a scheduled thread early', () => {
  /** The labels the chain walk drove the claim with, in order. */
  function claimedLabels(): string[] {
    return hoisted.claim.mock.calls.map(
      ([p]: [{ postId: string }]) => labelById.get(p.postId) ?? p.postId,
    );
  }

  it('publishes the whole chain, root first, from any post in it', async () => {
    await seedThread();
    const { res, payload } = buildResponse();

    await publishScheduledPostNow(
      buildRequest(idByLabel.get('c1') as string) as never,
      res as never,
    );

    expect(claimedLabels()).toEqual(['root', 'c1', 'c2']);
    // The response is still about the post that was asked for.
    expect(payload.value?.id).toBe(idByLabel.get('c1'));
  });

  it('stops at a post that will not publish, so nothing jumps its parent', async () => {
    await seedThread();
    hoisted.claim.mockImplementation(async ({ postId }: { postId: string }) => {
      if (postId === idByLabel.get('root')) return null;
      const record = await claimUnpublishedPost(postId, undefined);
      return record ? { id: postId } : null;
    });
    const { res, payload } = buildResponse();

    await publishScheduledPostNow(
      buildRequest(idByLabel.get('c1') as string) as never,
      res as never,
    );

    expect(claimedLabels()).toEqual(['root']);
    expect(payload.status).toBe(404);
  });

  it('refuses when a still-scheduled ancestor belongs to somebody else', async () => {
    await row('theirs', null, { owner: OTHER });
    await row('mine', 'theirs');
    const { res, payload } = buildResponse();

    await publishScheduledPostNow(
      buildRequest(idByLabel.get('mine') as string) as never,
      res as never,
    );

    expect(payload.status).toBe(409);
    expect(hoisted.claim).not.toHaveBeenCalled();
  });

  it('still publishes a lone scheduled post by itself', async () => {
    await row('solo', null);
    const { res, payload } = buildResponse();

    await publishScheduledPostNow(
      buildRequest(idByLabel.get('solo') as string) as never,
      res as never,
    );

    expect(hoisted.claim).toHaveBeenCalledTimes(1);
    expect(payload.value?.id).toBe(idByLabel.get('solo'));
  });

  it('tells the owner a post that already went out is not publishable again', async () => {
    await row('done', null, { status: 'published' });
    const { res, payload } = buildResponse();

    await publishScheduledPostNow(
      buildRequest(idByLabel.get('done') as string) as never,
      res as never,
    );

    expect(payload.status).toBe(409);
    expect(payload.value?.message).toBe('This post has already been published');
  });
});
