import { DelayedError, type Job, UnrecoverableError } from 'bullmq';
import { beforeEach, describe, expect, it, vi } from 'vitest';

/** What a failed job stores, and that cutting it short never changes the failure. */

const mocks = vi.hoisted(() => ({ zcard: vi.fn(async () => 0) }));

vi.mock('../../queue/connection', () => ({
  getQueueConnection: () => ({
    zremrangebyscore: async () => 0,
    zscore: async () => null,
    zcard: mocks.zcard,
    zadd: async () => 1,
  }),
}));

import { INBOX_REMOVAL_TRANSIENT_INTERVALS_MS } from '../../queue/constants';
import { deferFailedRemoval } from '../../queue/inboxRemoval';
import { shortenJobError, withShortFailures } from '../../queue/jobError';
import type { InboxJobData } from '../../queue/types';

const long = 'y'.repeat(100_000);

describe('shortenJobError', () => {
  it('shortens the message and the stack, keeping the error itself', async () => {
    for (const error of [new UnrecoverableError(long), new DelayedError(long), new Error(long)]) {
      const processor = withShortFailures(async () => {
        throw error;
      });

      await expect(processor({})).rejects.toBe(error);
      expect(error.message).toHaveLength(300);
      expect(error.stack?.length).toBeLessThanOrEqual(1_000);
    }
  });

  it('handles an error whose message is read-only, as a DOMException’s is', async () => {
    for (const name of ['AbortError', 'TimeoutError']) {
      const error = new DOMException(long, name);
      const processor = withShortFailures(async () => {
        throw error;
      });

      await expect(processor({})).rejects.toBe(error);
      expect(error.name).toBe(name);
      expect(error.message).toHaveLength(300);
    }
  });

  it('leaves what cannot be changed as it is, and never throws', () => {
    const frozen = Object.freeze(new Error(long));

    expect(() => shortenJobError(frozen)).not.toThrow();
    expect(frozen.message).toHaveLength(long.length);
    expect(() => shortenJobError('text')).not.toThrow();
  });

  it('passes the job and its token through', async () => {
    const processor = vi.fn(async (job: string, token?: string) => `${job}:${token}`);

    await expect(withShortFailures(processor)('job', 'token')).resolves.toBe('job:token');
  });
});

describe('a Delete that failed on a DOMException timeout', () => {
  beforeEach(() => vi.clearAllMocks());

  it('keeps its long schedule', async () => {
    const job = {
      id: 'inbox-1',
      data: {
        activity: { type: 'Delete', object: 'https://remote.example/notes/1' },
        verifiedActorUri: 'https://remote.example/users/bob',
      },
      updateData: vi.fn(),
      moveToDelayed: vi.fn(),
    };
    const before = Date.now();

    await expect(
      deferFailedRemoval(
        job as unknown as Job<InboxJobData>,
        'token',
        new DOMException(long, 'TimeoutError'),
      ),
    ).rejects.toBeInstanceOf(DelayedError);

    expect(job.moveToDelayed.mock.calls[0][0]).toBeGreaterThanOrEqual(
      before + INBOX_REMOVAL_TRANSIENT_INTERVALS_MS[0],
    );
  });
});
