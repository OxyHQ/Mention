import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { eq, inArray } from 'drizzle-orm';

/**
 * The reads and writes behind Jetstream's handling of OUR Bluesky accounts,
 * against real rows: the active DIDs (only `active` accounts with a DID), our
 * record AT-URIs resolved to the local posts they were published from, and an
 * inbound Bluesky follow stored once per follow record.
 */

import { findActiveAccountDids, findOwnRecordPosts } from '../../../db/atproto/accountRepository';
import {
  findInboundAtprotoFollowsByRecord,
  upsertInboundAtprotoFollow,
} from '../../../db/federation/followRepository';
import { closePostgres, connectPostgres, getDb } from '../../../db/postgres';
import { atprotoAccounts, atprotoRecords } from '../../../db/schema/atproto';
import { federatedFollows } from '../../../db/schema/federation';
import { clearFederationScope, federationScope, seedPost } from '../../helpers/federationFixtures';

const scope = federationScope('atproto-own-inbound');
const ACTIVE = scope.user('active');
const PROVISIONING = scope.user('provisioning');
const ACTIVE_DID = 'did:plc:owninboundactive0000000000';
const PROVISIONING_DID = 'did:plc:owninboundprovisioning0000';
const FOLLOWER = 'did:plc:owninboundfollower00000000';
const POST_COLLECTION = 'app.bsky.feed.post';

beforeAll(async () => {
  await connectPostgres();
});

afterEach(async () => {
  const db = getDb();
  await db.delete(federatedFollows).where(eq(federatedFollows.remoteActorUri, FOLLOWER));
  await db
    .delete(atprotoAccounts)
    .where(inArray(atprotoAccounts.oxyUserId, [ACTIVE, PROVISIONING]));
  await clearFederationScope(scope);
});

afterAll(async () => {
  await closePostgres();
});

async function seedAccounts(): Promise<void> {
  await getDb()
    .insert(atprotoAccounts)
    .values([
      {
        oxyUserId: ACTIVE,
        did: ACTIVE_DID,
        handle: 'own-inbound-active.mention.earth',
        username: 'active',
        status: 'active',
      },
      {
        oxyUserId: PROVISIONING,
        did: PROVISIONING_DID,
        handle: 'own-inbound-provisioning.mention.earth',
        username: 'provisioning',
        status: 'provisioning',
      },
    ]);
}

describe('our Bluesky accounts, inbound', () => {
  it('lists only the active accounts with their DID', async () => {
    await seedAccounts();

    const active = await findActiveAccountDids();

    expect(active).toContainEqual({ did: ACTIVE_DID, oxyUserId: ACTIVE });
    expect(active.map((row) => row.did)).not.toContain(PROVISIONING_DID);
  });

  it('resolves our post records to the local posts, and nothing else', async () => {
    await seedAccounts();
    const local = await seedPost(scope, { oxyUserId: ACTIVE });
    const uri = `at://${ACTIVE_DID}/${POST_COLLECTION}/3kours`;
    await getDb().insert(atprotoRecords).values({
      oxyUserId: ACTIVE,
      collection: POST_COLLECTION,
      subject: local.id,
      rkey: '3kours',
      uri,
      cid: 'bafyours',
    });

    const found = await findOwnRecordPosts(
      [uri, `at://${ACTIVE_DID}/${POST_COLLECTION}/unknown`],
      POST_COLLECTION,
    );

    expect(found).toEqual(new Map([[uri, { id: local.id, threadId: local.threadId ?? null }]]));
    expect(await findOwnRecordPosts([uri], 'app.bsky.feed.like')).toEqual(new Map());
  });

  it('stores an inbound follow once per follow record', async () => {
    const first = `at://${FOLLOWER}/app.bsky.graph.follow/3kfirst`;
    const second = `at://${FOLLOWER}/app.bsky.graph.follow/3ksecond`;

    expect(await upsertInboundAtprotoFollow(ACTIVE, FOLLOWER, first)).toBe(true);
    expect(await upsertInboundAtprotoFollow(ACTIVE, FOLLOWER, first)).toBe(false);

    const [row] = await getDb()
      .select()
      .from(federatedFollows)
      .where(eq(federatedFollows.remoteActorUri, FOLLOWER));
    expect(row).toMatchObject({
      localUserId: ACTIVE,
      direction: 'inbound',
      status: 'accepted',
      network: 'atproto',
      activityId: first,
    });
    expect(await findInboundAtprotoFollowsByRecord(FOLLOWER, first)).toEqual([
      { id: row.id, localUserId: ACTIVE },
    ]);

    // A new follow record (unfollowed and followed again) is a new follow.
    expect(await upsertInboundAtprotoFollow(ACTIVE, FOLLOWER, second)).toBe(true);
    expect(await findInboundAtprotoFollowsByRecord(FOLLOWER, first)).toEqual([]);
    expect(await findInboundAtprotoFollowsByRecord(FOLLOWER, second)).toHaveLength(1);
  });
});
