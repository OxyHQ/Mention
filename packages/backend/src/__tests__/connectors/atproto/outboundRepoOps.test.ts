import { beforeEach, describe, expect, it, vi } from 'vitest';

type Row = { rkey: string; uri: string; cid: string; createdAt: Date };
const records = new Map<string, Row>();
const key = (user: string, collection: string, subject: string) =>
  `${user}|${collection}|${subject}`;
const ownDids = new Set<string>();

vi.mock('../../../db/atproto/accountRepository', () => ({
  findRecord: vi.fn(
    async (user: string, collection: string, subject: string) =>
      records.get(key(user, collection, subject)) ?? null,
  ),
  saveRecord: vi.fn(
    async (row: {
      oxyUserId: string;
      collection: string;
      subject: string;
      rkey: string;
      uri: string;
      cid: string;
    }) => {
      records.set(key(row.oxyUserId, row.collection, row.subject), {
        rkey: row.rkey,
        uri: row.uri,
        cid: row.cid,
        createdAt: new Date(),
      });
    },
  ),
  deleteRecordMapping: vi.fn(async (user: string, collection: string, subject: string) => {
    records.delete(key(user, collection, subject));
  }),
  isOwnAccountDid: vi.fn(async (did: string) => ownDids.has(did)),
  findPostRecordRef: vi.fn(async () => null),
}));

vi.mock('../../../connectors/atproto/pds/sessions', () => ({
  withAccessToken: (_did: string, _user: string, write: (token: string) => Promise<unknown>) =>
    write('token'),
}));

let version = 0;
const pds = {
  putRecord: vi.fn(
    async (_token: string, input: { repo: string; collection: string; rkey: string }) => {
      version++;
      return { uri: `at://${input.repo}/${input.collection}/${input.rkey}`, cid: `cid-${version}` };
    },
  ),
  deleteRecord: vi.fn(async () => undefined),
};
vi.mock('../../../connectors/atproto/pds/pdsClient', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../connectors/atproto/pds/pdsClient')>()),
  pdsClient: pds,
}));

const SUBJECT = { uri: 'at://did:plc:bob/app.bsky.feed.post/3kbob', cid: 'bafybob' };
const refs = vi.fn(
  async (): Promise<{ ref: typeof SUBJECT; root: typeof SUBJECT } | null> => ({
    ref: SUBJECT,
    root: SUBJECT,
  }),
);
vi.mock('../../../connectors/atproto/outbound/refs', () => ({
  resolvePostRefs: () => refs(),
}));

type Write = import('../../../connectors/atproto/outbound/postWrite').PostWrite;
const postWrite = vi.fn(
  async (): Promise<Write> => ({
    kind: 'record',
    createdAt: new Date('2026-12-01T00:00:00Z'),
    record: { $type: 'app.bsky.feed.post', text: 'hi' },
  }),
);
vi.mock('../../../connectors/atproto/outbound/postWrite', () => ({
  buildPostWrite: () => postWrite(),
}));

const { applyRepoOp, isRepoOp } = await import('../../../connectors/atproto/outbound/repoOps');
const { postRecordKey } = await import('../../../connectors/atproto/outbound/tid');
const { PdsError } = await import('../../../connectors/atproto/pds/pdsClient');

const DID = 'did:plc:abcdefghijklmnopqrstuvwx';
const ACCOUNT = { oxyUserId: 'user-1', did: DID };
const LIKE = {
  op: 'like.put' as const,
  postId: 'p1',
  rkey: '3kliketid2222',
  createdAt: '2026-12-13T00:00:00Z',
};

beforeEach(() => {
  records.clear();
  ownDids.clear();
  version = 0;
  vi.clearAllMocks();
});

describe('idempotent writes', () => {
  it('likes once: a second like of the same post writes nothing', async () => {
    expect(await applyRepoOp(ACCOUNT, LIKE)).toBe('written');
    expect(await applyRepoOp(ACCOUNT, { ...LIKE, rkey: '3klikeagain22' })).toBe('skipped');
    expect(pds.putRecord).toHaveBeenCalledTimes(1);
    expect(pds.putRecord).toHaveBeenCalledWith('token', {
      repo: DID,
      collection: 'app.bsky.feed.like',
      rkey: LIKE.rkey,
      record: {
        $type: 'app.bsky.feed.like',
        subject: SUBJECT,
        createdAt: '2026-12-13T00:00:00.000Z',
      },
    });
  });

  it('writes no like of a post that has no record', async () => {
    refs.mockResolvedValueOnce(null);
    expect(await applyRepoOp(ACCOUNT, LIKE)).toBe('skipped');
    expect(pds.putRecord).not.toHaveBeenCalled();
  });

  it('deletes a like by the key it was written under, once', async () => {
    await applyRepoOp(ACCOUNT, LIKE);
    expect(await applyRepoOp(ACCOUNT, { op: 'like.delete', postId: 'p1' })).toBe('deleted');
    expect(pds.deleteRecord).toHaveBeenCalledWith('token', {
      repo: DID,
      collection: 'app.bsky.feed.like',
      rkey: LIKE.rkey,
    });
    expect(await applyRepoOp(ACCOUNT, { op: 'like.delete', postId: 'p1' })).toBe('skipped');
    expect(pds.deleteRecord).toHaveBeenCalledTimes(1);
  });

  it('writes a post under its derived key, and an edit replaces it with swapRecord', async () => {
    const rkey = postRecordKey('p1', new Date('2026-12-01T00:00:00Z'));
    expect(await applyRepoOp(ACCOUNT, { op: 'post.put', postId: 'p1' })).toBe('written');
    expect(pds.putRecord.mock.calls[0][1]).toEqual({
      repo: DID,
      collection: 'app.bsky.feed.post',
      rkey,
      record: { $type: 'app.bsky.feed.post', text: 'hi' },
    });
    await applyRepoOp(ACCOUNT, { op: 'post.put', postId: 'p1' });
    expect(pds.putRecord.mock.calls[1][1]).toMatchObject({ rkey, swapRecord: 'cid-1' });
    expect(records.get(key('user-1', 'app.bsky.feed.post', 'p1'))?.cid).toBe('cid-2');
  });

  it('puts again without the swap when the mapping is behind the repository', async () => {
    await applyRepoOp(ACCOUNT, { op: 'post.put', postId: 'p1' });
    pds.putRecord.mockRejectedValueOnce(
      new PdsError('com.atproto.repo.putRecord', 400, 'InvalidSwap', 'swap failed'),
    );
    expect(await applyRepoOp(ACCOUNT, { op: 'post.put', postId: 'p1' })).toBe('written');
    expect(pds.putRecord.mock.calls[2][1]).not.toHaveProperty('swapRecord');
  });

  it('deletes the record of a post that is gone or no longer public', async () => {
    await applyRepoOp(ACCOUNT, { op: 'post.put', postId: 'p1' });
    postWrite.mockResolvedValueOnce({ kind: 'remove' });
    expect(await applyRepoOp(ACCOUNT, { op: 'post.put', postId: 'p1' })).toBe('deleted');
    expect(records.size).toBe(0);
    postWrite.mockResolvedValueOnce({ kind: 'remove' });
    expect(await applyRepoOp(ACCOUNT, { op: 'post.put', postId: 'p1' })).toBe('skipped');
    expect(pds.deleteRecord).toHaveBeenCalledTimes(1);
  });

  it('writes nothing for a reply whose parent has no record', async () => {
    postWrite.mockResolvedValueOnce({ kind: 'skip', reason: 'parent-has-no-record' });
    expect(await applyRepoOp(ACCOUNT, { op: 'post.put', postId: 'p1' })).toBe('skipped');
    expect(pds.putRecord).not.toHaveBeenCalled();
  });

  it('follows a Bluesky account once, and never one of Mention’s own accounts (phase 2)', async () => {
    const follow = {
      op: 'follow.put' as const,
      did: 'did:plc:bob',
      rkey: '3kfollow22222',
      createdAt: '2026-12-13T00:00:00Z',
    };
    expect(await applyRepoOp(ACCOUNT, follow)).toBe('written');
    expect(await applyRepoOp(ACCOUNT, follow)).toBe('skipped');
    ownDids.add('did:plc:ours');
    expect(await applyRepoOp(ACCOUNT, { ...follow, did: 'did:plc:ours' })).toBe('skipped');
    expect(pds.putRecord).toHaveBeenCalledTimes(1);
  });

  it('reads back only the writes it knows', () => {
    expect(isRepoOp(LIKE)).toBe(true);
    expect(isRepoOp({ op: 'like.put', postId: 'p1' })).toBe(false);
    expect(isRepoOp({ op: 'nope' })).toBe(false);
    expect(isRepoOp(null)).toBe(false);
  });
});
