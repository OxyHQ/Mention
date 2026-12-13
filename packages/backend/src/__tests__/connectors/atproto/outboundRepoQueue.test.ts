import type { PostContent } from '@mention/shared-types';
import type { LocalNetworkEvent } from '@oxy.so/federation';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AtprotoAccountRow } from '../../../db/atproto/accountRepository';

const accounts = new Map<string, Partial<AtprotoAccountRow>>();
vi.mock('../../../db/atproto/accountRepository', () => ({
  findAccountByUser: vi.fn(async (id: string) => accounts.get(id) ?? null),
}));

const queued = vi.fn();
vi.mock('../../../connectors/atproto/outbound/repoQueue', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../connectors/atproto/outbound/repoQueue')>()),
  queueRepoWrites: (...args: unknown[]) => queued(...args),
}));

const { opsForEvent, writeEventToRepository } = await import(
  '../../../connectors/atproto/outbound/outbound'
);
const { drainRepository, MAX_QUEUED_WRITES, RepoQueueError } = await import(
  '../../../connectors/atproto/outbound/repoQueue'
);
const realQueue = await vi.importActual<
  typeof import('../../../connectors/atproto/outbound/repoQueue')
>('../../../connectors/atproto/outbound/repoQueue');
const { PdsError } = await import('../../../connectors/atproto/pds/pdsClient');
type RepoQueueStore = import('../../../connectors/atproto/outbound/repoQueue').RepoQueueStore;
type RepoOp = import('../../../connectors/atproto/outbound/repoOps').RepoOp;

const DID = 'did:plc:abcdefghijklmnopqrstuvwx';
const USER = 'user-1';
const ACCOUNT = { oxyUserId: USER, did: DID };

const like = (postId: string): LocalNetworkEvent<PostContent> => ({
  kind: 'post.like',
  like: { _id: 'like-1', postId },
  actorOxyUserId: USER,
  actorUsername: 'nate',
});

beforeEach(() => {
  accounts.clear();
  queued.mockReset();
});

describe('inert without an active account', () => {
  it('writes nothing for a user who was never enrolled', async () => {
    await writeEventToRepository(like('p1'));
    expect(queued).not.toHaveBeenCalled();
  });

  it.each(['provisioning', 'deactivated', 'deleted'] as const)(
    'writes nothing for an account that is %s',
    async (status) => {
      accounts.set(USER, { oxyUserId: USER, did: DID, status });
      await writeEventToRepository(like('p1'));
      expect(queued).not.toHaveBeenCalled();
    },
  );

  it('queues the write in the repository of an active account', async () => {
    accounts.set(USER, { oxyUserId: USER, did: DID, status: 'active' });
    await writeEventToRepository(like('p1'));
    expect(queued).toHaveBeenCalledWith(ACCOUNT, [
      expect.objectContaining({ op: 'like.put', postId: 'p1' }),
    ]);
  });
});

describe('opsForEvent', () => {
  const now = new Date('2026-12-13T12:00:00.000Z');
  const base = { actorOxyUserId: USER, actorUsername: 'nate' };
  const post = { _id: 'p1', content: {}, visibility: 'public', createdAt: now.toISOString() };

  it('maps every event to its record write', () => {
    expect(opsForEvent({ kind: 'post.create', post, ...base }, { now })).toEqual([
      { op: 'post.put', postId: 'p1' },
    ]);
    expect(opsForEvent({ kind: 'post.update', post, ...base }, { now })).toEqual([
      { op: 'post.put', postId: 'p1' },
    ]);
    expect(opsForEvent({ kind: 'post.delete', post: { _id: 'p1' }, ...base })).toEqual([
      { op: 'post.delete', postId: 'p1' },
    ]);
    const boost = { _id: 'b1', boostOf: 'p9', createdAt: now };
    expect(opsForEvent({ kind: 'post.boost', boost, ...base }, { now })).toEqual([
      expect.objectContaining({ op: 'repost.put', postId: 'p9', createdAt: now.toISOString() }),
    ]);
    expect(opsForEvent({ kind: 'post.unboost', boost, ...base })).toEqual([
      { op: 'repost.delete', postId: 'p9' },
    ]);
    expect(opsForEvent({ kind: 'post.unlike', like: { _id: 'l', postId: 'p9' }, ...base })).toEqual(
      [{ op: 'like.delete', postId: 'p9' }],
    );
    expect(opsForEvent({ kind: 'actor.update', ...base })).toEqual([{ op: 'profile' }]);
  });

  it('writes a boost carried as a create as a repost, never as a blank post', () => {
    expect(
      opsForEvent({ kind: 'post.create', post: { ...post, boostOf: 'p9' }, ...base }, { now }),
    ).toEqual([expect.objectContaining({ op: 'repost.put', postId: 'p9' })]);
  });

  it('follows only a resolved DID', () => {
    const follow = {
      kind: 'follow.add' as const,
      localOxyUserId: USER,
      localUsername: 'nate',
      targetActorUri: 'alice.bsky.social',
    };
    expect(opsForEvent(follow)).toEqual([]);
    expect(opsForEvent(follow, { followDid: 'did:plc:alice', now })).toEqual([
      expect.objectContaining({ op: 'follow.put', did: 'did:plc:alice' }),
    ]);
    expect(
      opsForEvent({ ...follow, kind: 'follow.remove' }, { followDid: 'did:plc:alice' }),
    ).toEqual([{ op: 'follow.delete', did: 'did:plc:alice' }]);
  });
});

/** An in-memory store with the semantics of the Redis one. */
function memoryStore(): RepoQueueStore & { lists: Map<string, string[]>; held: Set<string> } {
  const lists = new Map<string, string[]>();
  const held = new Set<string>();
  const paused = new Map<string, number>();
  const list = (did: string) => lists.get(did) ?? lists.set(did, []).get(did) ?? [];
  return {
    lists,
    held,
    push: async (did, ops) => list(did).push(...ops),
    length: async (did) => list(did).length,
    head: async (did) => list(did)[0] ?? null,
    shift: async (did) => {
      list(did).shift();
    },
    clear: async (did) => {
      lists.delete(did);
    },
    pausedFor: async (did) => paused.get(did) ?? 0,
    pause: async (did, ms) => {
      paused.set(did, ms);
    },
    lock: async (did) => {
      if (held.has(did)) return null;
      held.add(did);
      return { renew: async () => undefined, release: async () => void held.delete(did) };
    },
  };
}

describe('the per-repository queue', () => {
  const active = async () => ({ did: DID, status: 'active' });

  async function queue(store: RepoQueueStore, ops: RepoOp[]) {
    const enqueueDrain = vi.fn(async () => true);
    await realQueue.queueRepoWrites(ACCOUNT, ops, {
      store,
      enqueueDrain,
      findAccount: active,
      apply: vi.fn(),
    });
    return enqueueDrain;
  }

  it('applies writes one at a time, in the order they were queued, and empties the list', async () => {
    const store = memoryStore();
    const ops: RepoOp[] = [
      { op: 'profile' },
      { op: 'post.put', postId: 'old' },
      { op: 'post.put', postId: 'new' },
    ];
    const enqueueDrain = await queue(store, ops);
    expect(enqueueDrain).toHaveBeenCalledWith(ACCOUNT);
    const applied: RepoOp[] = [];
    let inFlight = 0;
    const outcome = await drainRepository(ACCOUNT, {
      store,
      enqueueDrain,
      findAccount: active,
      apply: async (_, op) => {
        inFlight++;
        expect(inFlight).toBe(1);
        applied.push(op);
        inFlight--;
      },
    });
    expect(outcome).toEqual({ kind: 'drained', applied: 3 });
    expect(applied).toEqual(ops);
    expect(store.lists.get(DID)).toEqual([]);
    expect(store.held.size).toBe(0);
  });

  it('waits while another drain holds the repository', async () => {
    const store = memoryStore();
    await queue(store, [{ op: 'profile' }]);
    store.held.add(DID);
    const apply = vi.fn();
    const outcome = await drainRepository(ACCOUNT, {
      store,
      enqueueDrain: vi.fn(),
      findAccount: active,
      apply,
    });
    expect(outcome.kind).toBe('wait');
    expect(apply).not.toHaveBeenCalled();
  });

  it('keeps a write that failed on something that may pass at the head, and throws', async () => {
    const store = memoryStore();
    await queue(store, [
      { op: 'post.put', postId: 'a' },
      { op: 'post.put', postId: 'b' },
    ]);
    await expect(
      drainRepository(ACCOUNT, {
        store,
        enqueueDrain: vi.fn(),
        findAccount: active,
        apply: async () => {
          throw new PdsError('com.atproto.repo.putRecord', 502, undefined, 'bad gateway');
        },
      }),
    ).rejects.toThrow('502');
    expect(store.lists.get(DID)).toHaveLength(2);
    expect(store.held.size).toBe(0);
  });

  it('drops a write the PDS refuses for good, so it cannot block the ones behind it', async () => {
    const store = memoryStore();
    await queue(store, [
      { op: 'post.put', postId: 'bad' },
      { op: 'post.put', postId: 'good' },
    ]);
    const applied: string[] = [];
    const outcome = await drainRepository(ACCOUNT, {
      store,
      enqueueDrain: vi.fn(),
      findAccount: active,
      apply: async (_, op) => {
        if (op.op === 'post.put' && op.postId === 'bad') {
          throw new PdsError('com.atproto.repo.putRecord', 400, 'InvalidRecord', 'nope');
        }
        if (op.op === 'post.put') applied.push(op.postId);
      },
    });
    expect(outcome).toEqual({ kind: 'drained', applied: 2 });
    expect(applied).toEqual(['good']);
  });

  it('pauses the repository for as long as a 429 asked, keeping the write', async () => {
    const store = memoryStore();
    await queue(store, [{ op: 'profile' }]);
    const outcome = await drainRepository(ACCOUNT, {
      store,
      enqueueDrain: vi.fn(),
      findAccount: active,
      apply: async () => {
        throw new PdsError('com.atproto.repo.putRecord', 429, 'RateLimitExceeded', '', 42_000);
      },
    });
    expect(outcome).toEqual({ kind: 'wait', ms: 42_000 });
    expect(await store.pausedFor(DID)).toBe(42_000);
    expect(store.lists.get(DID)).toHaveLength(1);
  });

  it('drops the writes of an account torn down meanwhile, and waits for one being created', async () => {
    const store = memoryStore();
    await queue(store, [{ op: 'profile' }]);
    const apply = vi.fn();
    expect(
      await drainRepository(ACCOUNT, {
        store,
        enqueueDrain: vi.fn(),
        findAccount: async () => ({ did: DID, status: 'provisioning' }),
        apply,
      }),
    ).toMatchObject({ kind: 'wait' });
    expect(store.lists.get(DID)).toHaveLength(1);
    expect(
      await drainRepository(ACCOUNT, {
        store,
        enqueueDrain: vi.fn(),
        findAccount: async () => ({ did: DID, status: 'deleted' }),
        apply,
      }),
    ).toEqual({ kind: 'drained', applied: 0 });
    expect(store.lists.has(DID)).toBe(false);
    expect(apply).not.toHaveBeenCalled();
  });

  it('refuses writes past the bound and without a queue', async () => {
    const store = memoryStore();
    await store.push(
      DID,
      Array.from({ length: MAX_QUEUED_WRITES }, () => '{}'),
    );
    await expect(queue(store, [{ op: 'profile' }])).rejects.toBeInstanceOf(RepoQueueError);
    await expect(realQueue.queueRepoWrites(ACCOUNT, [{ op: 'profile' }], null)).rejects.toThrow(
      'No queue',
    );
  });
});
