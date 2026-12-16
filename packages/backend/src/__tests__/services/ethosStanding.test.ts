import { CrowdSourceApiError, CrowdSourceTransportError } from '@crowdsource.you/core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createMemoryCache } from '../helpers/memoryCache';

const { balanceOf, store } = vi.hoisted(() => ({
  balanceOf: vi.fn(),
  store: new Map<string, unknown>(),
}));

// The real standing service; setup.ts doubles it for every other file.
vi.unmock('../../services/accounts/ethosStanding');

vi.mock('../../services/moderation/crowdSourceClient', () => ({
  getCrowdSourceClient: () => ({ ethos: { balanceOf } }),
}));
vi.mock('../../utils/cache', () => ({ createCache: () => createMemoryCache(store) }));

import {
  hasNegativeEthos,
  negativeEthosAmong,
  resetEthosStanding,
} from '../../services/accounts/ethosStanding';
import { logger } from '../../utils/logger';

const refusal = (
  status: number,
  code: ConstructorParameters<typeof CrowdSourceApiError>[0]['code'],
) => new CrowdSourceApiError({ status, code, message: `refused ${status}` });

/** CrowdSource's answer for each account; `undefined` is an account with no standing. */
function standings(totals: Record<string, number>) {
  balanceOf.mockImplementation(async (id: string) => ({
    userId: id,
    total: totals[id] ?? 0,
    trustTier: 'new',
    reviewableByJury: true,
  }));
}

describe('Ethos standing', () => {
  beforeEach(() => {
    store.clear();
    balanceOf.mockReset();
    resetEthosStanding();
    vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    vi.spyOn(logger, 'debug').mockImplementation(() => undefined);
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe('scoring on', () => {
    it('is true below zero, false at zero and above', async () => {
      standings({ low: -1, zero: 0, high: 40 });

      expect(await hasNegativeEthos('low')).toBe(true);
      expect(await hasNegativeEthos('zero')).toBe(false);
      expect(await hasNegativeEthos('high')).toBe(false);
    });

    it('asks CrowdSource as a service, without a purpose', async () => {
      standings({ a: -3 });

      await hasNegativeEthos('a');

      expect(balanceOf).toHaveBeenCalledWith('a', { signal: expect.any(AbortSignal) });
    });

    it('remembers a verdict, so a page view is not a CrowdSource request', async () => {
      standings({ a: -3 });

      await hasNegativeEthos('a');
      await hasNegativeEthos('a');
      await negativeEthosAmong(['a']);

      expect(balanceOf).toHaveBeenCalledTimes(1);
    });

    it('reverts when the account is back at zero, once the verdict has aged out', async () => {
      standings({ a: -3 });
      expect(await hasNegativeEthos('a')).toBe(true);

      standings({ a: 0 });
      // Still the remembered verdict.
      expect(await hasNegativeEthos('a')).toBe(true);
      store.clear();

      expect(await hasNegativeEthos('a')).toBe(false);
    });

    it('answers a batch with one bounded group of reads at a time', async () => {
      const totals: Record<string, number> = {};
      const ids = Array.from({ length: 60 }, (_, index) => `u${index}`);
      for (const id of ids) totals[id] = id === 'u7' || id === 'u59' ? -2 : 5;
      standings(totals);
      let running = 0;
      let peak = 0;
      const answer = balanceOf.getMockImplementation()!;
      balanceOf.mockImplementation(async (id: string) => {
        running += 1;
        peak = Math.max(peak, running);
        await new Promise((resolve) => setTimeout(resolve, 1));
        running -= 1;
        return answer(id);
      });

      const negative = await negativeEthosAmong([...ids, 'u7', '']);

      expect(negative).toEqual(new Set(['u7', 'u59']));
      expect(balanceOf).toHaveBeenCalledTimes(60);
      expect(peak).toBeLessThanOrEqual(25);
    });

    it('holds no standing for an account CrowdSource has no record of, or does not process', async () => {
      balanceOf.mockRejectedValueOnce(refusal(404, 'not_found'));
      balanceOf.mockRejectedValueOnce(
        new CrowdSourceApiError({
          status: 403,
          code: 'forbidden',
          message: 'region',
          details: { reason: 'region_not_eligible' },
        }),
      );

      expect(await hasNegativeEthos('unknown')).toBe(false);
      expect(await hasNegativeEthos('eu')).toBe(false);
      // A person's own answer, not an outage: nobody is paused, and it is remembered.
      standings({ other: -1 });
      expect(await hasNegativeEthos('other')).toBe(true);
      expect(await hasNegativeEthos('unknown')).toBe(false);
      expect(balanceOf).toHaveBeenCalledTimes(3);
    });
  });

  describe('scoring off (CrowdSource answers 503)', () => {
    beforeEach(() => {
      balanceOf.mockRejectedValue(refusal(503, 'service_unavailable'));
    });

    it('gives nobody a verdict, quietly', async () => {
      expect(await hasNegativeEthos('a')).toBe(false);
      expect(await hasNegativeEthos('b')).toBe(false);
      expect(await negativeEthosAmong(['a', 'b', 'c'])).toEqual(new Set());

      expect(logger.warn).not.toHaveBeenCalled();
      expect(logger.debug).toHaveBeenCalledOnce();
    });

    it('asks once, then pauses every read instead of refusing on every page view', async () => {
      for (const id of ['a', 'b', 'c', 'd']) await hasNegativeEthos(id);
      await negativeEthosAmong(['e', 'f']);

      expect(balanceOf).toHaveBeenCalledTimes(1);
    });

    it('asks again when the pause is over, and sees scoring switched on', async () => {
      vi.useFakeTimers();
      try {
        expect(await hasNegativeEthos('a')).toBe(false);
        standings({ a: -4 });
        expect(await hasNegativeEthos('a')).toBe(false);

        await vi.advanceTimersByTimeAsync(5 * 60 * 1000 + 1);

        expect(await hasNegativeEthos('a')).toBe(true);
      } finally {
        vi.useRealTimers();
      }
    });
  });

  describe('a read that fails', () => {
    it.each([
      ['a refused credential', refusal(403, 'forbidden')],
      ['a limit', refusal(429, 'rate_limited')],
      ['an outage', new CrowdSourceTransportError('connect ECONNREFUSED')],
      ['a timeout', new CrowdSourceTransportError('aborted', { retryable: false })],
      ['an unexpected failure', new Error('boom')],
    ])('leaves the account indexable (%s)', async (_name, error) => {
      balanceOf.mockRejectedValue(error);

      expect(await hasNegativeEthos('a')).toBe(false);
      expect(await negativeEthosAmong(['a', 'b'])).toEqual(new Set());
      expect(balanceOf).toHaveBeenCalledTimes(1);
    });

    it('is logged where it deserves attention', async () => {
      balanceOf.mockRejectedValue(refusal(403, 'forbidden'));

      await hasNegativeEthos('a');

      expect(logger.warn).toHaveBeenCalledWith(
        '[Ethos] standing unavailable; reads paused',
        expect.objectContaining({ retryable: false }),
      );
    });

    it('is never remembered as a verdict', async () => {
      balanceOf.mockRejectedValueOnce(new CrowdSourceTransportError('connect ECONNREFUSED'));
      expect(await hasNegativeEthos('a')).toBe(false);
      resetEthosStanding();
      standings({ a: -2 });

      expect(await hasNegativeEthos('a')).toBe(true);
    });
  });
});
