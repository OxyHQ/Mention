import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * The drain of `federation_delivery_queue` in queue mode: at the leader's start,
 * and under enforced capacity periodically, where the deliveries a full queue
 * turned away wait.
 */

const mocks = vi.hoisted(() => ({
  mode: 'enforce' as 'off' | 'shadow' | 'enforce',
  findUnmigratedDeliveries: vi.fn(),
  markDeliveriesMigrated: vi.fn(),
  deleteMigratedDeliveries: vi.fn(),
  enqueueDeliveryWithJobId: vi.fn(),
  settleDeliveryOverflow: vi.fn(),
}));

vi.mock('../../queue/admissionMode', () => ({ queueAdmissionMode: () => mocks.mode }));
vi.mock('../../queue/connection', () => ({
  isQueueEnabled: () => true,
  getQueueConnection: vi.fn(),
}));
vi.mock('../../queue/queues', () => ({
  getPeriodicQueue: () => null,
  getDeliveryQueue: () => ({}),
}));
vi.mock('../../queue/producers', () => ({
  enqueueDeliveryWithJobId: mocks.enqueueDeliveryWithJobId,
}));
vi.mock('../../queue/deliveryOverflow', () => ({
  settleDeliveryOverflow: mocks.settleDeliveryOverflow,
}));
vi.mock('../../connectors/activitypub/constants', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../connectors/activitypub/constants')>()),
  FEDERATION_ENABLED: true,
}));
vi.mock('../../db/federation/deliveryQueueRepository', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../db/federation/deliveryQueueRepository')>()),
  findUnmigratedDeliveries: mocks.findUnmigratedDeliveries,
  markDeliveriesMigrated: mocks.markDeliveriesMigrated,
  deleteMigratedDeliveries: mocks.deleteMigratedDeliveries,
}));

import {
  DELIVERY_DRAIN_INTERVAL_MS,
  DELIVERY_DRAIN_PAGE_SIZE,
  DELIVERY_DRAIN_WINDOW_MS,
} from '../../queue/constants';
import { federationJobScheduler } from '../../services/federation/FederationJobScheduler';

const row = (id: string) => ({
  id,
  activityJson: { id: `https://local/a/${id}`, type: 'Create' },
  targetInbox: 'https://remote.example/inbox',
  senderOxyUserId: 'oxy_alice',
});
const offered = () => mocks.enqueueDeliveryWithJobId.mock.calls.map((call) => call[1]);
const settle = () => vi.advanceTimersByTimeAsync(0);
const tick = () => vi.advanceTimersByTimeAsync(DELIVERY_DRAIN_INTERVAL_MS);

beforeEach(() => {
  vi.useFakeTimers();
  vi.resetAllMocks();
  mocks.mode = 'enforce';
  mocks.findUnmigratedDeliveries.mockResolvedValue([row('1'), row('2'), row('3')]);
  mocks.enqueueDeliveryWithJobId.mockResolvedValue('queued');
});

afterEach(() => {
  federationJobScheduler.stop();
  vi.useRealTimers();
});

describe('outside enforce', () => {
  it('drains once at the start, marking rows, and never again', async () => {
    mocks.mode = 'shadow';

    federationJobScheduler.start();
    await settle();
    await vi.advanceTimersByTimeAsync(DELIVERY_DRAIN_INTERVAL_MS * 5);

    expect(mocks.findUnmigratedDeliveries).toHaveBeenCalledTimes(1);
    expect(mocks.findUnmigratedDeliveries).toHaveBeenCalledWith(
      DELIVERY_DRAIN_PAGE_SIZE,
      undefined,
      undefined,
    );
    expect(mocks.markDeliveriesMigrated).toHaveBeenCalledWith(['1', '2', '3']);
    expect(mocks.deleteMigratedDeliveries).not.toHaveBeenCalled();
    expect(mocks.settleDeliveryOverflow).not.toHaveBeenCalled();
  });
});

describe('under enforce', () => {
  it('stops at the first refusal, and starts from the same row next time', async () => {
    mocks.enqueueDeliveryWithJobId
      .mockResolvedValueOnce('queued')
      .mockResolvedValueOnce('payload-budget');

    federationJobScheduler.start();
    await settle();

    expect(offered()).toEqual(['delivery:migrated:1', 'delivery:migrated:2']);
    expect(mocks.deleteMigratedDeliveries).toHaveBeenCalledWith(['1']);
    expect(mocks.findUnmigratedDeliveries).toHaveBeenCalledTimes(1);
    expect(mocks.settleDeliveryOverflow).not.toHaveBeenCalled();
  });

  it('reads no further while the queue has no room', async () => {
    mocks.enqueueDeliveryWithJobId.mockResolvedValue('backlog');

    federationJobScheduler.start();
    await settle();
    await tick();

    expect(offered()).toEqual(['delivery:migrated:1', 'delivery:migrated:1']);
    expect(mocks.deleteMigratedDeliveries).not.toHaveBeenCalled();
  });

  it('passes over a row no job may carry', async () => {
    mocks.enqueueDeliveryWithJobId.mockResolvedValueOnce('payload-size');

    federationJobScheduler.start();
    await settle();

    expect(mocks.deleteMigratedDeliveries).toHaveBeenCalledWith(['2', '3']);
  });

  it('reads a bounded window periodically, and ends the overflow once drained', async () => {
    federationJobScheduler.start();
    await settle();
    mocks.findUnmigratedDeliveries.mockResolvedValue([]);
    await tick();

    const since = mocks.findUnmigratedDeliveries.mock.calls.at(-1)?.[2] as Date;
    expect(Date.now() - since.getTime()).toBe(DELIVERY_DRAIN_WINDOW_MS);
    expect(mocks.settleDeliveryOverflow).toHaveBeenCalledTimes(2);
  });

  it('does not end the overflow while a row could not be queued', async () => {
    mocks.enqueueDeliveryWithJobId.mockRejectedValueOnce(new Error('queue down'));

    federationJobScheduler.start();
    await settle();

    expect(mocks.deleteMigratedDeliveries).toHaveBeenCalledWith(['2', '3']);
    expect(mocks.settleDeliveryOverflow).not.toHaveBeenCalled();
  });

  it('runs one drain at a time and survives a failed one', async () => {
    let fail: (error: Error) => void = () => undefined;
    mocks.findUnmigratedDeliveries.mockImplementationOnce(
      () =>
        new Promise((_resolve, reject) => {
          fail = reject;
        }),
    );

    federationJobScheduler.start();
    await tick();
    expect(mocks.findUnmigratedDeliveries).toHaveBeenCalledTimes(1);

    fail(new Error('database down'));
    await tick();
    expect(mocks.findUnmigratedDeliveries).toHaveBeenCalledTimes(2);
  });

  it('stops offering rows when leadership is lost, and keeps what it queued', async () => {
    mocks.enqueueDeliveryWithJobId.mockImplementationOnce(async () => {
      federationJobScheduler.stop();
      return 'queued';
    });

    federationJobScheduler.start();
    await settle();
    await vi.advanceTimersByTimeAsync(DELIVERY_DRAIN_INTERVAL_MS * 3);

    expect(offered()).toEqual(['delivery:migrated:1']);
    expect(mocks.deleteMigratedDeliveries).toHaveBeenCalledWith(['1']);
    expect(mocks.findUnmigratedDeliveries).toHaveBeenCalledTimes(1);
    expect(mocks.settleDeliveryOverflow).not.toHaveBeenCalled();
  });

  it('drains again under a new term while the old one is still reading', async () => {
    mocks.findUnmigratedDeliveries.mockImplementationOnce(() => new Promise(() => undefined));

    federationJobScheduler.start();
    federationJobScheduler.stop();
    federationJobScheduler.start();
    await settle();

    expect(mocks.findUnmigratedDeliveries).toHaveBeenCalledTimes(2);
  });
});
