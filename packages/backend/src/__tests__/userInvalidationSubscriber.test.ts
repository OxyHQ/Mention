/**
 * Tests for the Oxy user-invalidation subscriber.
 *
 * The three properties that make this safe to run on every task:
 *
 *  - A `profile` invalidation drops EVERY cache of that user — the shared Redis
 *    user-summary and viewer-languages entries plus BOTH per-process Oxy client
 *    response caches. The
 *    SDK caches are per-process, so missing them leaves each task serving its
 *    own stale `GET /users/:id` for another five minutes; the Redis eviction
 *    alone is not sufficient and a test that only asserted it would pass while
 *    the bug survived.
 *  - Startup is INERT on failure. No Redis, a refused connection or a failed
 *    subscribe must return `null` and never throw into server boot — losing the
 *    push signal costs a TTL, while throwing costs the process.
 *  - The subscribe confirmation is logged, because it is the only evidence the
 *    signal is live: a subscriber that silently failed to attach looks exactly
 *    like one attached to a quiet channel.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { OXY_USER_INVALIDATION_CHANNEL } from '@oxy.so/contracts';

const mocks = vi.hoisted(() => ({
  connect: vi.fn(),
  subscribe: vi.fn(),
  unsubscribe: vi.fn(),
  quit: vi.fn(),
  publisherQuit: vi.fn(),
  invalidateUserSummaries: vi.fn(),
  invalidateProfilesByHandle: vi.fn(),
  invalidateViewerLanguages: vi.fn(),
  invalidateOxyAuthorVisibility: vi.fn(),
  serviceInvalidate: vi.fn(() => 0),
  runtimeInvalidate: vi.fn(() => 0),
  info: vi.fn(),
  warn: vi.fn(),
  publishAliasChange: vi.fn(),
  scheduleAuthorPostPagePurge: vi.fn(),
  purgeProfilePages: vi.fn(),
}));

vi.mock('../utils/redis', () => ({
  createRedisPubSub: () => ({
    subscriber: {
      isOpen: true,
      connect: mocks.connect,
      subscribe: mocks.subscribe,
      unsubscribe: mocks.unsubscribe,
      quit: mocks.quit,
    },
    publisher: { isOpen: true, quit: mocks.publisherQuit },
  }),
}));

vi.mock('../utils/oxyHelpers', () => ({
  getServiceOxyClient: () => ({
    http: { invalidateCache: mocks.serviceInvalidate },
  }),
}));

vi.mock('../runtime/oxyClient', () => ({
  getRuntimeOxyClient: () => ({
    http: { invalidateCache: mocks.runtimeInvalidate },
  }),
}));

vi.mock('../services/accounts/userSummaryCache', () => ({
  invalidate: mocks.invalidateUserSummaries,
}));

vi.mock('../services/accounts/profileByHandle', () => ({
  invalidateProfilesByHandle: mocks.invalidateProfilesByHandle,
}));

vi.mock('../utils/viewerLanguage', () => ({
  invalidateViewerLanguages: mocks.invalidateViewerLanguages,
}));

vi.mock('../services/accounts/oxyAuthorVisibilityCache', () => ({
  invalidateOxyAuthorVisibility: mocks.invalidateOxyAuthorVisibility,
}));

vi.mock('../services/federation/aliasPublication', () => ({
  publishAliasChange: mocks.publishAliasChange,
}));

vi.mock('../services/webshell/postPageEdgePurge', () => ({
  scheduleAuthorPostPagePurge: mocks.scheduleAuthorPostPagePurge,
}));

vi.mock('../services/webshell/profilePageEdgePurge', () => ({
  purgeProfilePages: mocks.purgeProfilePages,
}));

vi.mock('../utils/logger', () => ({
  logger: { info: mocks.info, warn: mocks.warn, error: vi.fn(), debug: vi.fn() },
}));

import { startUserInvalidationSubscriber } from '../services/accounts/userInvalidationSubscriber';

/** Run the handler the subscriber registered, as Redis would on a message. */
function deliver(raw: string): void {
  const handler = mocks.subscribe.mock.calls[0]?.[1] as (message: string) => void;
  handler(raw);
}

const VALID = JSON.stringify({ userId: 'user-1', reason: 'profile', at: 1 });

describe('startUserInvalidationSubscriber', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.connect.mockResolvedValue(undefined);
    mocks.subscribe.mockResolvedValue(undefined);
    mocks.unsubscribe.mockResolvedValue(undefined);
    mocks.quit.mockResolvedValue(undefined);
    mocks.publisherQuit.mockResolvedValue(undefined);
  });

  it('subscribes to the contract channel and logs the confirmation', async () => {
    const handle = await startUserInvalidationSubscriber();

    expect(handle).not.toBeNull();
    expect(mocks.subscribe).toHaveBeenCalledTimes(1);
    expect(mocks.subscribe.mock.calls[0][0]).toBe(OXY_USER_INVALIDATION_CHANNEL);
    expect(mocks.info).toHaveBeenCalledWith('[UserInvalidation] subscriber enabled', {
      channel: OXY_USER_INVALIDATION_CHANNEL,
    });
  });

  it('drops the Redis summary, the cached profile, the viewer languages, the author visibility AND both per-process SDK caches', async () => {
    await startUserInvalidationSubscriber();
    deliver(VALID);

    // The profile's page is purged first (it reads the handles the by-handle eviction below forgets), so the evictions follow it.
    await vi.waitFor(() => expect(mocks.invalidateUserSummaries).toHaveBeenCalledWith(['user-1']));
    expect(mocks.purgeProfilePages).toHaveBeenCalledWith(
      { oxyUserId: 'user-1' },
      'profile_changed',
      {
        dedupeKey: 'oxy|1',
      },
    );
    expect(mocks.purgeProfilePages.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.invalidateProfilesByHandle.mock.invocationCallOrder[0],
    );
    // The profile header reads it: kept, it named a replaced avatar copy Oxy had deleted.
    expect(mocks.invalidateProfilesByHandle).toHaveBeenCalledWith(['user-1']);
    expect(mocks.invalidateViewerLanguages).toHaveBeenCalledWith(['user-1']);
    expect(mocks.invalidateOxyAuthorVisibility).toHaveBeenCalledWith(['user-1']);
    // Both clients, or one task keeps answering from its own stale copy.
    const sweep = expect.objectContaining({
      keys: ['GET:/users/user-1'],
      prefixes: expect.arrayContaining([expect.any(String)]),
    });
    expect(mocks.serviceInvalidate).toHaveBeenCalledWith(sweep);
    expect(mocks.runtimeInvalidate).toHaveBeenCalledWith(sweep);
  });

  it("asks for the account's post pages to be re-checked, once per event across tasks, after the visibility eviction", async () => {
    await startUserInvalidationSubscriber();
    deliver(VALID);

    await vi.waitFor(() =>
      expect(mocks.scheduleAuthorPostPagePurge).toHaveBeenCalledWith('user-1', 'oxy|1'),
    );
    expect(mocks.invalidateOxyAuthorVisibility.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.scheduleAuthorPostPagePurge.mock.invocationCallOrder[0],
    );
  });

  it('hands every profile event to the alias check, which rebroadcasts a changed alsoKnownAs', async () => {
    mocks.publishAliasChange.mockResolvedValue('unchanged');
    await startUserInvalidationSubscriber();
    deliver(VALID);

    expect(mocks.publishAliasChange).toHaveBeenCalledWith({
      userId: 'user-1',
      reason: 'profile',
      at: 1,
    });
  });

  it('ignores a message that fails the contract schema', async () => {
    await startUserInvalidationSubscriber();
    // `graph` is suppressed at the publisher and rejected by the wire schema.
    deliver(JSON.stringify({ userId: 'user-1', reason: 'graph', at: 1 }));
    deliver('not json');

    expect(mocks.invalidateUserSummaries).not.toHaveBeenCalled();
    expect(mocks.warn).toHaveBeenCalled();
  });

  it('never throws out of the message handler', async () => {
    mocks.invalidateUserSummaries.mockImplementation(() => {
      throw new Error('redis down');
    });
    await startUserInvalidationSubscriber();

    expect(() => deliver(VALID)).not.toThrow();
  });

  it('returns null instead of throwing when the connection fails', async () => {
    mocks.connect.mockRejectedValue(new Error('ECONNREFUSED'));

    await expect(startUserInvalidationSubscriber()).resolves.toBeNull();
    expect(mocks.warn).toHaveBeenCalled();
  });

  it('returns null instead of throwing when subscribing fails', async () => {
    mocks.subscribe.mockRejectedValue(new Error('subscribe failed'));

    await expect(startUserInvalidationSubscriber()).resolves.toBeNull();
  });

  it('unsubscribes and closes both clients on stop', async () => {
    const handle = await startUserInvalidationSubscriber();
    await handle?.stop();

    expect(mocks.unsubscribe).toHaveBeenCalledWith(OXY_USER_INVALIDATION_CHANNEL);
    expect(mocks.quit).toHaveBeenCalled();
    expect(mocks.publisherQuit).toHaveBeenCalled();
  });
});
