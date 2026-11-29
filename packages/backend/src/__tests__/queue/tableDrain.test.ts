import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * The deliveries a full queue turned away wait in `federation_delivery_queue`;
 * the scheduler leader hands them back as room appears, not only when it starts.
 */

const mocks = vi.hoisted(() => ({
  findUnmigratedDeliveries: vi.fn(),
  markDeliveriesMigrated: vi.fn(),
  enqueueDeliveryWithJobId: vi.fn(),
}));

vi.mock('../../queue/connection', () => ({
  isQueueEnabled: () => true,
  getQueueConnection: vi.fn(),
}));
vi.mock('../../queue/queues', () => ({ getPeriodicQueue: () => null }));
vi.mock('../../queue/producers', () => ({
  enqueueDeliveryWithJobId: mocks.enqueueDeliveryWithJobId,
}));
vi.mock('../../connectors/activitypub/constants', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../connectors/activitypub/constants')>()),
  FEDERATION_ENABLED: true,
}));
vi.mock('../../db/federation/deliveryQueueRepository', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../db/federation/deliveryQueueRepository')>()),
  findUnmigratedDeliveries: mocks.findUnmigratedDeliveries,
  markDeliveriesMigrated: mocks.markDeliveriesMigrated,
}));

import { DELIVERY_DRAIN_INTERVAL_MS } from '../../queue/constants';
import { federationJobScheduler } from '../../services/federation/FederationJobScheduler';

const row = {
  id: 'row-1',
  activityJson: { id: 'https://local/a/1', type: 'Create' },
  targetInbox: 'https://remote.example/inbox',
  senderOxyUserId: 'oxy_alice',
};

beforeEach(() => {
  vi.useFakeTimers();
  vi.clearAllMocks();
  mocks.findUnmigratedDeliveries.mockResolvedValue([row]);
});

afterEach(() => {
  federationJobScheduler.stop();
  vi.useRealTimers();
});

describe('the table drain in queue mode', () => {
  it('keeps offering a row the queue refused, until it is taken', async () => {
    mocks.enqueueDeliveryWithJobId.mockResolvedValueOnce(false).mockResolvedValue(true);

    federationJobScheduler.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(mocks.markDeliveriesMigrated).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(DELIVERY_DRAIN_INTERVAL_MS);
    expect(mocks.markDeliveriesMigrated).toHaveBeenCalledWith(['row-1']);
  });

  it('runs one drain at a time and survives a failed one', async () => {
    let fail: (error: Error) => void = () => undefined;
    mocks.findUnmigratedDeliveries.mockImplementationOnce(
      () =>
        new Promise((_resolve, reject) => {
          fail = reject;
        }),
    );
    mocks.enqueueDeliveryWithJobId.mockResolvedValue(true);

    federationJobScheduler.start();
    await vi.advanceTimersByTimeAsync(DELIVERY_DRAIN_INTERVAL_MS);
    expect(mocks.findUnmigratedDeliveries).toHaveBeenCalledTimes(1);

    fail(new Error('database down'));
    await vi.advanceTimersByTimeAsync(DELIVERY_DRAIN_INTERVAL_MS);
    expect(mocks.findUnmigratedDeliveries).toHaveBeenCalledTimes(2);
  });

  it('stops with the scheduler', async () => {
    mocks.enqueueDeliveryWithJobId.mockResolvedValue(true);
    federationJobScheduler.start();
    await vi.advanceTimersByTimeAsync(0);

    federationJobScheduler.stop();
    await vi.advanceTimersByTimeAsync(DELIVERY_DRAIN_INTERVAL_MS * 3);

    expect(mocks.findUnmigratedDeliveries).toHaveBeenCalledTimes(1);
  });
});
