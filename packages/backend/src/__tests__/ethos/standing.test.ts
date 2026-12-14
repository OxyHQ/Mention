import { beforeEach, describe, expect, it, vi } from 'vitest';

const request = vi.fn();
vi.mock('../../utils/oxyHelpers', () => ({
  getServiceOxyClient: () => ({ http: { request } }),
}));

// The suite's setup replaces this module with an always-open answer; this file tests the real one.
const { ethosScoringEnabled, getEthosStanding, getEthosThresholds, resetEthosStandingCache } =
  await vi.importActual<typeof import('../../services/ethos/standing')>(
    '../../services/ethos/standing',
  );

const standing = (over: Record<string, unknown> = {}) => ({
  userId: 'u1',
  scoringEnabled: true,
  balance: -4,
  tier: 'negative',
  canPost: false,
  features: { links: false, dmStrangers: false, createCommunity: false },
  thresholds: {
    links: { current: 3, pending: { value: 5, effectiveAt: '2026-12-21T00:00:00.000Z' } },
    dmStrangers: { current: 3, pending: null },
    createCommunity: { current: 8, pending: null },
  },
  appealUrl: 'https://mention.org/appeal',
  ...over,
});

describe('Ethos standing reader', () => {
  beforeEach(() => {
    request.mockReset();
    resetEthosStandingCache();
  });

  it("reads the account's true signed balance and thresholds from Oxy", async () => {
    request.mockResolvedValue(standing());
    const result = await getEthosStanding('u1');
    expect(result.balance).toBe(-4);
    expect(result.canPost).toBe(false);
    expect(result.thresholds?.links.pending?.value).toBe(5);
    expect(request).toHaveBeenCalledWith(
      expect.objectContaining({ method: 'GET', url: '/ethos/u1/standing' }),
    );
  });

  it('keeps an answer for a short while, one read for many checks', async () => {
    request.mockResolvedValue(standing());
    await Promise.all([getEthosStanding('u1'), getEthosStanding('u1'), getEthosStanding('u1')]);
    await getEthosStanding('u1');
    expect(request).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['an unreachable Oxy', () => request.mockRejectedValue(new Error('ECONNREFUSED'))],
    [
      'a 404',
      () => request.mockRejectedValue(Object.assign(new Error('Not found'), { status: 404 })),
    ],
    ['an answer it cannot read', () => request.mockResolvedValue({ balance: 'lots' })],
  ])('fails OPEN on %s: nothing binds, everything is allowed', async (_name, arrange) => {
    arrange();
    const result = await getEthosStanding('u1');
    expect(result).toMatchObject({
      scoringEnabled: false,
      canPost: true,
      features: { links: true, dmStrangers: true, createCommunity: true },
    });
  });

  it('remembers a failure only briefly, so a recovered Oxy is read again', async () => {
    vi.useFakeTimers();
    try {
      request.mockRejectedValueOnce(new Error('down')).mockResolvedValue(standing());
      expect((await getEthosStanding('u1')).canPost).toBe(true);
      await getEthosStanding('u1');
      expect(request).toHaveBeenCalledTimes(1);
      vi.advanceTimersByTime(16_000);
      expect((await getEthosStanding('u1')).canPost).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it('reads global scoring from the public thresholds, and treats a missing flag as OFF', async () => {
    request.mockResolvedValue({ scoringEnabled: true, computedAt: '2026-12-14T00:00:00.000Z' });
    expect(await ethosScoringEnabled()).toBe(true);
    resetEthosStandingCache();
    request.mockResolvedValue({ computedAt: '2026-12-14T00:00:00.000Z' });
    expect(await ethosScoringEnabled()).toBe(false);
    resetEthosStandingCache();
    request.mockRejectedValue(new Error('down'));
    expect(await ethosScoringEnabled()).toBe(false);
    expect(await getEthosThresholds()).toBeNull();
  });
});
