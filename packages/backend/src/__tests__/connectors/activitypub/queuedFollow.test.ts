import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { closePostgres, connectPostgres } from '../../../db/postgres';
import {
  clearFederationScope,
  federationScope,
  readFollows,
  seedActor,
  seedFollow,
} from '../../helpers/federationFixtures';

/**
 * A durable follow reports sent only once a delivery queue holds the Follow, and
 * otherwise leaves the row as it was so that a retry sends it. The delivery
 * engine, its Mention adapters, the connector and the rows are real; the two
 * queues, the inbox safety check and the publication policy are not.
 */

const scope = federationScope('queued-follow');
const HOUR_MS = 60 * 60 * 1000;

const mocks = vi.hoisted(() => ({
  enqueueDelivery: vi.fn(),
  insertDelivery: vi.fn(),
  assertSafePublicUrl: vi.fn(),
}));

vi.mock('@oxy.so/core/server', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@oxy.so/core/server')>()),
  assertSafePublicUrl: mocks.assertSafePublicUrl,
}));
vi.mock('../../../queue/producers', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../queue/producers')>()),
  enqueueDelivery: mocks.enqueueDelivery,
}));
vi.mock('../../../db/federation/deliveryQueueRepository', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../db/federation/deliveryQueueRepository')>()),
  insertDelivery: mocks.insertDelivery,
}));
vi.mock('../../../services/federation/publicationPolicy', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../services/federation/publicationPolicy')>()),
  authorizeFederationDelivery: vi.fn(async () => true),
}));
vi.mock('../../../connectors/activitypub/constants', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../connectors/activitypub/constants')>()),
  FEDERATION_ENABLED: true,
  isBlockedDomain: (domain: string) => domain === 'blocked.queued-follow.test',
}));

import { activityPubConnector } from '../../../connectors/activitypub/ActivityPubConnector';
import { ensureTransportFollow } from '../../../connectors/transportFollows';

const follower = { oxyUserId: scope.localUserId, username: 'nate' };
const options = { connector: activityPubConnector, durable: true };

beforeAll(async () => {
  await connectPostgres();
});

afterAll(async () => {
  await closePostgres();
});

beforeEach(async () => {
  await clearFederationScope(scope);
  vi.clearAllMocks();
  mocks.assertSafePublicUrl.mockResolvedValue({ ok: true });
  mocks.enqueueDelivery.mockResolvedValue(true);
  mocks.insertDelivery.mockResolvedValue(undefined);
});

afterEach(async () => {
  await clearFederationScope(scope);
});

describe('a durable ActivityPub follow', () => {
  it('writes a new follow pending before queueing, so its Accept finds it', async () => {
    const { uri, inboxUrl } = await seedActor(scope);
    let rowsWhenQueued: number | undefined;
    mocks.enqueueDelivery.mockImplementation(async () => {
      rowsWhenQueued = (await readFollows(scope)).length;
      return true;
    });

    await expect(ensureTransportFollow(follower, uri, options)).resolves.toEqual({
      sent: true,
      actorUri: uri,
    });

    expect(mocks.enqueueDelivery).toHaveBeenCalledWith(
      expect.objectContaining({
        targetInbox: inboxUrl,
        activityJson: expect.objectContaining({ type: 'Follow', object: uri }),
      }),
    );
    expect(rowsWhenQueued).toBe(1);
    expect(await readFollows(scope)).toMatchObject([{ remoteActorUri: uri, status: 'pending' }]);
  });

  it('counts the fallback table as queued', async () => {
    const { uri } = await seedActor(scope);
    mocks.enqueueDelivery.mockResolvedValue(false);

    await expect(ensureTransportFollow(follower, uri, options)).resolves.toMatchObject({
      sent: true,
    });
    expect(mocks.insertDelivery).toHaveBeenCalledTimes(1);
    expect(await readFollows(scope)).toHaveLength(1);
  });

  it.each([
    [
      'neither queue takes it',
      () => {
        mocks.enqueueDelivery.mockResolvedValueOnce(false);
        mocks.insertDelivery.mockRejectedValueOnce(new Error('table unavailable'));
      },
      'table unavailable',
    ],
    [
      'the safety check refuses the inbox',
      () => {
        mocks.assertSafePublicUrl.mockResolvedValueOnce({ ok: false, reason: 'dns' });
      },
      'could not be queued',
    ],
  ])('rejects with no row when %s, and a retry sends it', async (_label, fail, message) => {
    const { uri } = await seedActor(scope);
    fail();

    await expect(ensureTransportFollow(follower, uri, options)).rejects.toThrow(message);
    expect(await readFollows(scope)).toEqual([]);

    await expect(ensureTransportFollow(follower, uri, options)).resolves.toMatchObject({
      sent: true,
    });
    expect(await readFollows(scope)).toHaveLength(1);
  });

  it('leaves a stale pending row stale when the resend fails', async () => {
    const { uri } = await seedActor(scope);
    const at = new Date(Date.now() - 25 * HOUR_MS);
    await seedFollow(scope, {
      remoteActorUri: uri,
      direction: 'outbound',
      status: 'pending',
      createdAt: at,
      updatedAt: at,
    });
    const resend = { ...options, resendStalePending: true };
    mocks.assertSafePublicUrl.mockResolvedValueOnce({ ok: false, reason: 'dns' });

    await expect(ensureTransportFollow(follower, uri, resend)).rejects.toThrow(
      'could not be queued',
    );
    expect((await readFollows(scope))[0].updatedAt).toEqual(at);

    await expect(ensureTransportFollow(follower, uri, resend)).resolves.toMatchObject({
      sent: true,
    });
  });

  it('rejects a Follow the engine refused, instead of reporting it sent', async () => {
    const uri = 'https://blocked.queued-follow.test/users/remote';

    await expect(ensureTransportFollow(follower, uri, options)).rejects.toThrow('was not queued');
    expect(mocks.enqueueDelivery).not.toHaveBeenCalled();
    expect(await readFollows(scope)).toEqual([]);
  });
});
