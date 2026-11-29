import { adultSafetyFixture } from '../helpers/adultSafety';
vi.mock('../../utils/oxyHelpers', () => ({
  getServiceOxyClient: () => ({ safety: adultSafetyFixture() }),
  // The publish-now route asks whether the caller manages the post; the caller
  // here is its owner, so neither is consulted.
  callerAccountAccess: () => undefined,
  callerOxyUser: () => undefined,
}));
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Response } from 'express';

/**
 * A scheduled reply whose parent is deleted while it waits, against real rows. It
 * must never go out on its own, as if it stood alone: it moves to its author's
 * drafts, and only their publish of the draft sends it.
 */

vi.mock('../../runtime/socketServer', () => ({ getRuntimeSocketServer: () => undefined }));

import type { OxyAuthRequest } from '@oxy.so/core/server';
import { publishScheduledPostNow } from '../../controllers/posts/scheduledPosts';
import type { PostRecord } from '../../db/posts/postRecord';
import { claimUnpublishedPost, deletePostRecord } from '../../db/posts/postRepository';
import { closePostgres, connectPostgres } from '../../db/postgres';
import { postCreationService } from '../../services/posts/PostCreationService';
import { clearServiceScope, readPost, seedPost, serviceScope } from '../helpers/serviceFixtures';

const scope = serviceScope('detached-scheduled-reply');
const OWNER = scope.user('author');
const STRANGER = scope.user('someone-else');

const publishSpy = vi.spyOn(postCreationService, 'publishScheduledPost');
const later = () => new Date(Date.now() + 60 * 60 * 1000);

/** A reply scheduled to a post that is then removed, and the reply that continues it. */
async function orphanedThread() {
  const parent = await seedPost(scope, { oxyUserId: STRANGER });
  const reply = await seedPost(scope, {
    oxyUserId: OWNER,
    status: 'scheduled',
    scheduledFor: later(),
    parentPostId: parent.id,
  });
  const continuation = await seedPost(scope, {
    oxyUserId: OWNER,
    status: 'scheduled',
    scheduledFor: later(),
    parentPostId: reply.id,
  });
  await deletePostRecord(parent.id, undefined);
  return { reply: reply.id, continuation: continuation.id };
}

beforeAll(async () => {
  await connectPostgres();
});

beforeEach(() => {
  publishSpy.mockClear();
  publishSpy.mockImplementation(async (post: PostRecord) => post);
});

afterEach(async () => {
  await clearServiceScope(scope);
});

afterAll(async () => {
  publishSpy.mockRestore();
  await closePostgres();
});

describe('a scheduled reply whose parent is gone', () => {
  it('is not published when its time comes: it and its continuation become drafts', async () => {
    const { reply, continuation } = await orphanedThread();

    // What the sweep calls.
    const result = await postCreationService.claimAndPublishScheduledPost({ postId: reply });

    expect(result).toBeNull();
    expect(publishSpy).not.toHaveBeenCalled();
    for (const id of [reply, continuation]) {
      const stored = await readPost(id);
      expect(stored?.status).toBe('draft');
      expect(stored?.scheduledFor).toBeFalsy();
    }
    expect((await readPost(reply))?.isReply).toBe(true);
  });

  it('cannot be claimed even by a caller that checked before the parent went', async () => {
    const { reply } = await orphanedThread();

    expect(await claimUnpublishedPost(reply, OWNER)).toBeNull();
    expect((await readPost(reply))?.status).toBe('scheduled');
  });

  it("is left alone by somebody else's publish", async () => {
    const { reply } = await orphanedThread();

    await postCreationService.claimAndPublishScheduledPost({ postId: reply, ownerId: STRANGER });

    expect((await readPost(reply))?.status).toBe('scheduled');
  });

  it('goes out when its author publishes the draft', async () => {
    const { reply } = await orphanedThread();
    await postCreationService.claimAndPublishScheduledPost({ postId: reply });

    const published = await postCreationService.claimAndPublishScheduledPost({
      postId: reply,
      ownerId: OWNER,
      from: 'draft',
    });

    expect(published).not.toBeNull();
    expect(publishSpy).toHaveBeenCalledTimes(1);
  });

  it('tells an author who asks to publish it now where it went', async () => {
    const { reply, continuation } = await orphanedThread();
    const answer = { status: 0, body: undefined as unknown };
    const res = {
      status(code: number) {
        answer.status = code;
        return this;
      },
      json(body: unknown) {
        answer.body = body;
        return this;
      },
    } as unknown as Response;

    // Asked on the continuation: its chain starts at the reply that lost its parent.
    await publishScheduledPostNow(
      { user: { id: OWNER }, params: { id: continuation } } as unknown as OxyAuthRequest,
      res,
    );

    expect(answer).toEqual({
      status: 409,
      body: { message: 'The post this replies to is gone. It was moved to your drafts.' },
    });
    expect(publishSpy).not.toHaveBeenCalled();
    expect((await readPost(reply))?.status).toBe('draft');
  });

  it('still publishes a scheduled post that is not a reply', async () => {
    const root = await seedPost(scope, {
      oxyUserId: OWNER,
      status: 'scheduled',
      scheduledFor: later(),
    });

    expect(
      await postCreationService.claimAndPublishScheduledPost({ postId: root.id }),
    ).not.toBeNull();
  });
});
