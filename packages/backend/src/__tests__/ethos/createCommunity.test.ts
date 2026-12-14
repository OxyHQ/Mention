import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { EthosStanding } from '../../services/ethos/standing';

const standings = new Map<string, EthosStanding>();
const written = vi.hoisted(() => vi.fn());
vi.mock('../../services/ethos/standing', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../services/ethos/standing')>();
  return {
    ...actual,
    getEthosStanding: vi.fn(async (id: string) => standings.get(id) ?? actual.openStanding(id)),
  };
});
vi.mock('../../services/accounts/publishAsAccount', () => ({
  assertCanPublishAsAccount: vi.fn(async () => ({})),
  membershipAuthorizesActingFor: vi.fn(),
}));
vi.mock('../../services/monetization/memberships/safety', () => ({
  requireMembershipSafety: vi.fn(async () => undefined),
  membershipSafetyDecisions: vi.fn(),
}));
vi.mock('../../db/postgres', () => ({
  getDb: () => ({
    transaction: async () => {
      written();
      throw new Error('reached the database');
    },
  }),
}));

import { createMembershipCommunity } from '../../services/monetization/memberships/communities';

const actor = (accountId: string) => ({ accountId, requester: {} }) as never;
const input = { ownerOxyUserId: 'owner', name: 'Club', slug: 'club' } as never;
const locked = (scoringEnabled: boolean): EthosStanding => ({
  userId: 'x',
  scoringEnabled,
  balance: 1,
  tier: 'new',
  canPost: true,
  features: { links: true, dmStrangers: true, createCommunity: false },
  appealUrl: null,
});

beforeEach(() => {
  standings.clear();
  written.mockClear();
});

describe('creating a community needs the minimum Ethos', () => {
  it('refuses below the threshold, before anything is written', async () => {
    standings.set('low', locked(true));
    await expect(createMembershipCommunity(actor('low'), input)).rejects.toMatchObject({
      statusCode: 403,
      code: 'ETHOS_FEATURE_LOCKED',
      details: { feature: 'createCommunity' },
    });
    expect(written).not.toHaveBeenCalled();
  });

  it('goes on to create while scoring is off, or when Oxy cannot say', async () => {
    standings.set('off', locked(false));
    await expect(createMembershipCommunity(actor('off'), input)).rejects.toThrow(
      'reached the database',
    );
    await expect(createMembershipCommunity(actor('unknown'), input)).rejects.toThrow(
      'reached the database',
    );
    expect(written).toHaveBeenCalledTimes(2);
  });
});
