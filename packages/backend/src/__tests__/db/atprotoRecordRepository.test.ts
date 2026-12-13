import { afterAll, afterEach, beforeAll, expect, it } from 'bun:test';
import { randomUUID } from 'node:crypto';
import { inArray } from 'drizzle-orm';
import {
  claimHandle,
  deleteRecordMapping,
  findActiveAccountsByUsers,
  findPostRecordRef,
  findRecord,
  isOwnAccountDid,
  recordAccountDid,
  saveRecord,
  setAccountStatus,
} from '../../db/atproto/accountRepository';
import { closePostgres, connectPostgres, getDb } from '../../db/postgres';
import { atprotoAccounts } from '../../db/schema/atproto';

const users: string[] = [];
const COLLECTION = 'app.bsky.feed.post';

async function account(status: 'provisioning' | 'active' | 'deleted') {
  const oxyUserId = `atproto-records-${randomUUID()}`;
  const did = `did:plc:${randomUUID().replace(/-/g, '').slice(0, 24)}`;
  users.push(oxyUserId);
  await claimHandle(oxyUserId, 'someone', `${oxyUserId}.mention.earth`);
  await recordAccountDid(oxyUserId, did);
  await setAccountStatus(oxyUserId, status);
  return { oxyUserId, did };
}

beforeAll(async () => {
  await connectPostgres();
});

afterEach(async () => {
  if (users.length === 0) return;
  // Records go with their account (ON DELETE CASCADE).
  await getDb().delete(atprotoAccounts).where(inArray(atprotoAccounts.oxyUserId, users));
  users.length = 0;
});

afterAll(async () => {
  await closePostgres();
});

it('keeps one record per (account, collection, subject): a second save moves it', async () => {
  const { oxyUserId, did } = await account('active');
  const postId = randomUUID();
  const row = { oxyUserId, collection: COLLECTION, subject: postId, rkey: '3kaaaaaaaaaa2' };
  await saveRecord({ ...row, uri: `at://${did}/${COLLECTION}/3kaaaaaaaaaa2`, cid: 'cid-1' });
  await saveRecord({ ...row, uri: `at://${did}/${COLLECTION}/3kaaaaaaaaaa2`, cid: 'cid-2' });

  expect(await findRecord(oxyUserId, COLLECTION, postId)).toMatchObject({ cid: 'cid-2' });
  expect(await findPostRecordRef(postId, COLLECTION)).toEqual({
    uri: `at://${did}/${COLLECTION}/3kaaaaaaaaaa2`,
    cid: 'cid-2',
  });

  await deleteRecordMapping(oxyUserId, COLLECTION, postId);
  expect(await findRecord(oxyUserId, COLLECTION, postId)).toBeNull();
  expect(await findPostRecordRef(postId, COLLECTION)).toBeNull();
});

it('names only active accounts as mention targets, and knows every DID of ours', async () => {
  const active = await account('active');
  const provisioning = await account('provisioning');
  const deleted = await account('deleted');

  const found = await findActiveAccountsByUsers([
    active.oxyUserId,
    provisioning.oxyUserId,
    deleted.oxyUserId,
  ]);
  expect([...found.keys()]).toEqual([active.oxyUserId]);
  expect(found.get(active.oxyUserId)?.did).toBe(active.did);

  expect(await isOwnAccountDid(deleted.did)).toBe(true);
  expect(await isOwnAccountDid('did:plc:nobodynobodynobodynobod')).toBe(false);
});
