/**
 * Every write that takes a post page off the public web, or changes it, asks
 * for that page to leave Cloudflare's edge — against real rows, with the purge
 * itself as the seam (`postPageEdgePurge.test.ts` covers what it then does).
 *
 * The triggers: a deletion (with the replies and boosts it removes), a
 * moderation restriction, a merged federated edit, an author's account being
 * erased or a channel deleted, and an author Mention no longer shows (swept
 * over their posts). A native edit, an Oxy account change and a profile made
 * private have suites of their own, beside the harnesses they need.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { decisionFixture } from '@crowdsource.you/core/testing';

const mocks = vi.hoisted(() => ({
  purgePostPages: vi.fn(),
  purgeMediaEdge: vi.fn(),
  scheduleAuthorPostPagePurge: vi.fn(),
  authorSeoPolicy: vi.fn(),
  invalidatePostDetail: vi.fn(),
}));

vi.mock('../../services/webshell/postPageEdgePurge', () => ({
  purgePostPages: mocks.purgePostPages,
  scheduleAuthorPostPagePurge: mocks.scheduleAuthorPostPagePurge,
}));
vi.mock('../../services/media/mediaEdgePurge', () => ({
  purgeMediaEdge: mocks.purgeMediaEdge,
}));
vi.mock('../../services/posts/postDetailCache', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../services/posts/postDetailCache')>()),
  invalidate: mocks.invalidatePostDetail,
}));
vi.mock('../../services/webshell/postPageAuthorPolicy', () => ({
  authorSeoPolicy: mocks.authorSeoPolicy,
}));
// A deleted public post federates its Delete; nothing here is about that.
vi.mock('../../connectors/outboundFederation', () => ({
  federateAsResolvedActor: vi.fn(),
}));

import { PostType, PostVisibility } from '@mention/shared-types';
import { eq } from 'drizzle-orm';
import { closePostgres, connectPostgres, getDb } from '../../db/postgres';
import { moderationEnforcements } from '../../db/schema/moderation';
import { deleteAuthoredPost } from '../../services/posts/PostDeletionService';
import { applyDecisionEnforcement } from '../../services/moderation/ModerationEnforcementService';
import { eraseAccountPosts } from '../../services/accounts/accountErasure/erasePosts';
import { deleteBatchPosts } from '../../services/accounts/channelDeletion/channelCascadeQueries';
import { absorbTransportCopy } from '../../connectors/shared/transportCopies';
import {
  AUTHOR_SWEEP_BATCH,
  runAuthorPostPagePurge,
} from '../../services/webshell/authorPostPagePurge';
import { posts } from '../../db/schema/posts';
import { uuidv7 } from '@oxy.so/db';
import { findDependentPostIds } from '../../services/webshell/postPageDependents';
import { clearServiceScope, readPost, seedPost, serviceScope } from '../helpers/serviceFixtures';

const scope = serviceScope('edge-purge-triggers');
const usedDecisionIds: string[] = [];

/** The post ids of every `purgePostPages` call with this reason, flattened. */
function purgedFor(reason: string): string[] {
  return mocks.purgePostPages.mock.calls
    .filter(([, why]) => why === reason)
    .flatMap(([ids]) => ids as string[]);
}

/** The remote media URLs of every `purgeMediaEdge` call with this reason, flattened. */
function mediaPurgedFor(reason: string): string[] {
  return mocks.purgeMediaEdge.mock.calls
    .filter(([, why]) => why === reason)
    .flatMap(([input]) => (input as { urls?: string[] }).urls ?? []);
}

/** A post's federated media: one still remote, one the cache rewrote to an Oxy id. */
const REMOTE_PHOTO = 'https://files.remote.example/a.jpg';
const CACHED_ORIGIN = 'https://cdn.remote.example/b.jpg';
const withRemoteMedia = {
  content: {
    variants: [{ source: 'author' as const, text: 'a post with media', tag: 'en' }],
    media: [
      { id: REMOTE_PHOTO, type: 'image' as const },
      { id: 'oxy-file-id', type: 'image' as const, remoteUrl: CACHED_ORIGIN },
    ],
  },
};

beforeAll(() => connectPostgres());
afterAll(() => closePostgres());
beforeEach(() => {
  vi.clearAllMocks();
  mocks.purgePostPages.mockResolvedValue(undefined);
  mocks.purgeMediaEdge.mockResolvedValue({ tags: 0, calls: 0, accepted: true });
  mocks.invalidatePostDetail.mockResolvedValue(undefined);
  mocks.authorSeoPolicy.mockResolvedValue({ visible: false, indexable: false });
});
afterEach(async () => {
  await clearServiceScope(scope);
  while (usedDecisionIds.length > 0) {
    const id = usedDecisionIds.pop() as string;
    await getDb().delete(moderationEnforcements).where(eq(moderationEnforcements.decisionId, id));
  }
});

describe('a deletion', () => {
  it('purges the deleted post and the reply that went with it, after the commit', async () => {
    const author = scope.user('author');
    const post = await seedPost(scope, { oxyUserId: author });
    const reply = await seedPost(scope, {
      oxyUserId: scope.user('replier'),
      parentPostId: post.id,
      threadId: post.id,
      isReply: true,
    });

    const deleted = await deleteAuthoredPost(post.id, author);

    expect(deleted).not.toBeNull();
    expect(await readPost(post.id)).toBeNull();
    expect(purgedFor('delete').sort()).toEqual([post.id, reply.id].sort());
  });

  it('purges the surviving pages that repeated the deleted post', async () => {
    const author = scope.user('author');
    const parent = await seedPost(scope, { oxyUserId: scope.user('parent-author') });
    const reply = await seedPost(scope, {
      oxyUserId: author,
      parentPostId: parent.id,
      threadId: parent.id,
      isReply: true,
    });
    const quote = await seedPost(scope, {
      oxyUserId: scope.user('quoter'),
      type: PostType.QUOTE,
      quoteOf: reply.id,
    });

    await deleteAuthoredPost(reply.id, author);

    expect(purgedFor('delete').sort()).toEqual([reply.id, parent.id, quote.id].sort());
  });

  it('purges nothing when the claim matches no row', async () => {
    const post = await seedPost(scope, { oxyUserId: scope.user('author') });

    expect(await deleteAuthoredPost(post.id, scope.user('someone-else'))).toBeNull();
    expect(mocks.purgePostPages).not.toHaveBeenCalled();
  });
});

describe('a moderation decision', () => {
  it('purges a post it restricts', async () => {
    const post = await seedPost(scope);
    const decision = { ...decisionFixture({ outcome: 'violation' }), id: `dec_${randomUUID()}` };
    usedDecisionIds.push(decision.id);

    const outcomes = await applyDecisionEnforcement({
      decision,
      caseId: decision.caseId,
      subject: { type: 'post', id: post.id },
      mode: 'automatic',
    });

    expect(outcomes).toEqual([{ action: 'restrict', result: 'applied' }]);
    expect((await readPost(post.id))?.status).toBe('restricted');
    expect(purgedFor('moderation')).toEqual([post.id]);
  });

  it('still purges the page when the record cache cannot be evicted', async () => {
    const post = await seedPost(scope);
    const decision = { ...decisionFixture({ outcome: 'violation' }), id: `dec_${randomUUID()}` };
    usedDecisionIds.push(decision.id);
    // The enforcement's eviction only: teardown evicts through this module too.
    mocks.invalidatePostDetail.mockRejectedValueOnce(new Error('Redis gone'));

    const outcomes = await applyDecisionEnforcement({
      decision,
      caseId: decision.caseId,
      subject: { type: 'post', id: post.id },
      mode: 'automatic',
    });

    expect(outcomes).toEqual([{ action: 'restrict', result: 'applied' }]);
    expect(mocks.invalidatePostDetail).toHaveBeenCalledWith(post.id);
    expect(purgedFor('moderation')).toEqual([post.id]);
  });

  it('takes the federated media of a post it restricts off the edge', async () => {
    const post = await seedPost(scope, withRemoteMedia);
    const decision = { ...decisionFixture({ outcome: 'violation' }), id: `dec_${randomUUID()}` };
    usedDecisionIds.push(decision.id);

    await applyDecisionEnforcement({
      decision,
      caseId: decision.caseId,
      subject: { type: 'post', id: post.id },
      mode: 'automatic',
    });

    expect(mediaPurgedFor('media_moderation').sort()).toEqual([CACHED_ORIGIN, REMOTE_PHOTO]);
  });

  it('still restricts the post when the media purge throws', async () => {
    const post = await seedPost(scope, withRemoteMedia);
    const decision = { ...decisionFixture({ outcome: 'violation' }), id: `dec_${randomUUID()}` };
    usedDecisionIds.push(decision.id);
    mocks.purgeMediaEdge.mockRejectedValueOnce(new Error('unexpected'));

    const outcomes = await applyDecisionEnforcement({
      decision,
      caseId: decision.caseId,
      subject: { type: 'post', id: post.id },
      mode: 'automatic',
    });

    expect(outcomes).toEqual([{ action: 'restrict', result: 'applied' }]);
    expect((await readPost(post.id))?.status).toBe('restricted');
  });

  it('purges nothing when the decision is only observed', async () => {
    const post = await seedPost(scope);
    const decision = { ...decisionFixture({ outcome: 'violation' }), id: `dec_${randomUUID()}` };
    usedDecisionIds.push(decision.id);

    await applyDecisionEnforcement({
      decision,
      caseId: decision.caseId,
      subject: { type: 'post', id: post.id },
      mode: 'observe',
    });

    expect(mocks.purgePostPages).not.toHaveBeenCalled();
    expect(mocks.purgeMediaEdge).not.toHaveBeenCalled();
  });
});

describe('a federated edit merged from another transport copy', () => {
  const incoming = (text: string) => ({
    objectUri: `https://bridge.example/notes/${randomUUID()}`,
    actorUri: 'https://bridge.example/users/someone',
    facts: { rank: 1 as const, text, media: [], sensitive: false },
    content: { variants: [{ source: 'author' as const, text, tag: 'en' }] },
    mentions: [],
  });

  it('purges a public post the edit changed', async () => {
    const post = await seedPost(scope);
    expect(await absorbTransportCopy(post.id, incoming('edited body'), { edited: true })).toBe(
      true,
    );
    expect(purgedFor('edit')).toEqual([post.id]);
  });

  it('does not purge for a copy merged at ingest', async () => {
    const post = await seedPost(scope);
    await absorbTransportCopy(post.id, incoming('another copy'));
    expect(mocks.purgePostPages).not.toHaveBeenCalled();
  });
});

describe('an erased account', () => {
  it('purges every post of the account, batch by batch', async () => {
    const erased = scope.user('erased');
    const first = await seedPost(scope, { oxyUserId: erased });
    const second = await seedPost(scope, { oxyUserId: erased });

    const result = await eraseAccountPosts(erased, null);

    expect(result.posts).toBe(2);
    expect(purgedFor('author_erased').sort()).toEqual([first.id, second.id].sort());
    // No remote media, so no media purge at all.
    expect(mocks.purgeMediaEdge).not.toHaveBeenCalled();
  });

  it('takes the remote media of the erased posts off the edge, read before the delete', async () => {
    const erased = scope.user('erased-media');
    await seedPost(scope, { oxyUserId: erased, ...withRemoteMedia });

    await eraseAccountPosts(erased, null);

    expect(mediaPurgedFor('media_erasure').sort()).toEqual([CACHED_ORIGIN, REMOTE_PHOTO]);
    expect(mocks.purgeMediaEdge.mock.calls[0][2]).toEqual({ priority: 'sweep' });
  });

  it('finds the boosts, quotes and parent that repeat a post', async () => {
    const parent = await seedPost(scope);
    const post = await seedPost(scope, {
      parentPostId: parent.id,
      threadId: parent.id,
      isReply: true,
    });
    const boost = await seedPost(scope, {
      oxyUserId: scope.user('booster'),
      type: PostType.REPOST,
      boostOf: post.id,
      content: { variants: [] },
    });
    const quote = await seedPost(scope, {
      oxyUserId: scope.user('quoter'),
      type: PostType.QUOTE,
      quoteOf: post.id,
    });

    expect((await findDependentPostIds([post.id])).sort()).toEqual(
      [parent.id, boost.id, quote.id].sort(),
    );
  });

  it('purges a deleted channel’s posts', async () => {
    const channelPost = await seedPost(scope, { oxyUserId: scope.user('channel') });
    const row = {
      id: channelPost.id,
      oxyUserId: channelPost.oxyUserId,
      parentPostId: null,
      federationActivityId: null,
      federationUrl: null,
      visibility: 'public',
    };

    await deleteBatchPosts(
      { channelPosts: [row], boosts: [], rows: [row], lastId: channelPost.id } as never,
      false,
    );

    expect(purgedFor('author_erased')).toEqual([channelPost.id]);
  });

  it('takes a deleted channel’s remote media off the edge', async () => {
    const channelPost = await seedPost(scope, {
      oxyUserId: scope.user('channel-media'),
      ...withRemoteMedia,
    });
    const row = {
      id: channelPost.id,
      oxyUserId: channelPost.oxyUserId,
      parentPostId: null,
      federationActivityId: null,
      federationUrl: null,
      visibility: 'public',
    };

    await deleteBatchPosts(
      { channelPosts: [row], boosts: [], rows: [row], lastId: channelPost.id } as never,
      false,
    );

    expect(mediaPurgedFor('media_erasure').sort()).toEqual([CACHED_ORIGIN, REMOTE_PHOTO]);
  });
});

describe('an author Mention no longer shows', () => {
  it('sweeps their public posts and the public boosts of them, and nothing else', async () => {
    const hidden = scope.user('hidden');
    const shown = await seedPost(scope, { oxyUserId: hidden });
    await seedPost(scope, { oxyUserId: hidden, visibility: PostVisibility.FOLLOWERS_ONLY });
    await seedPost(scope, { oxyUserId: hidden, status: 'draft' });
    const boost = await seedPost(scope, {
      oxyUserId: scope.user('booster'),
      type: PostType.REPOST,
      boostOf: shown.id,
      content: { variants: [] },
    });

    const { swept } = await runAuthorPostPagePurge(hidden);

    expect(mocks.authorSeoPolicy).toHaveBeenCalledWith(hidden);
    expect(swept).toBe(2);
    expect(purgedFor('author_hidden').sort()).toEqual([shown.id, boost.id].sort());
    for (const [, , options] of mocks.purgePostPages.mock.calls) {
      expect(options).toEqual({ priority: 'sweep' });
    }
  });

  it('pages a widely boosted batch, so every boost is covered and no call exceeds a page', async () => {
    const hidden = scope.user('boosted');
    const original = await seedPost(scope, { oxyUserId: hidden });
    // One boost per account (`posts_one_repost_per_account_v2_key`).
    const boostRows = Array.from({ length: AUTHOR_SWEEP_BATCH + 1 }, (_, i) => ({
      id: uuidv7(),
      oxyUserId: scope.user(`booster-${i}`),
      type: PostType.REPOST,
      repostOf: original.id,
      visibility: PostVisibility.PUBLIC,
      status: 'published' as const,
    }));
    await getDb().insert(posts).values(boostRows);

    const { swept } = await runAuthorPostPagePurge(hidden);

    expect(swept).toBe(AUTHOR_SWEEP_BATCH + 2);
    const sizes = mocks.purgePostPages.mock.calls.map(([ids]) => (ids as string[]).length);
    expect(Math.max(...sizes)).toBeLessThanOrEqual(AUTHOR_SWEEP_BATCH);
    expect(new Set(purgedFor('author_hidden'))).toEqual(
      new Set([original.id, ...boostRows.map((row) => row.id)]),
    );
  });

  it('sweeps nothing when the page would still show them', async () => {
    const visible = scope.user('visible');
    await seedPost(scope, { oxyUserId: visible });
    mocks.authorSeoPolicy.mockResolvedValue({ visible: true, indexable: true });

    expect(await runAuthorPostPagePurge(visible)).toEqual({ swept: 0 });
    expect(mocks.purgePostPages).not.toHaveBeenCalled();
  });

  it('does not ask Oxy about an author with no public post', async () => {
    expect(await runAuthorPostPagePurge(scope.user('no-posts'))).toEqual({ swept: 0 });
    expect(mocks.authorSeoPolicy).not.toHaveBeenCalled();
  });
});
