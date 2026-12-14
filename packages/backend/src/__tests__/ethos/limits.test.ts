import type { Request, Response } from 'express';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { EthosStanding } from '../../services/ethos/standing';

const standings = new Map<string, EthosStanding>();
vi.mock('../../services/ethos/standing', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../services/ethos/standing')>();
  return {
    ...actual,
    getEthosStanding: vi.fn(async (id: string) => standings.get(id) ?? actual.openStanding(id)),
  };
});

import { bodyHasLinks, whenEthosNegative } from '../../middleware/ethosLimits';

const standing = (over: Partial<EthosStanding>): EthosStanding => ({
  userId: 'x',
  scoringEnabled: true,
  balance: 0,
  tier: 'new',
  canPost: true,
  features: { links: true, dmStrangers: true, createCommunity: true },
  appealUrl: null,
  ...over,
});

async function run(
  userId: string | undefined,
  body: unknown = {},
  applies?: (req: Request) => boolean,
) {
  const limiter = vi.fn((_req, _res, next) => next());
  const next = vi.fn();
  const req = { user: userId ? { id: userId } : undefined, body } as unknown as Request;
  await whenEthosNegative(limiter, applies)(req, {} as Response, next);
  return { limiter, next };
}

beforeEach(() => {
  standings.clear();
  standings.set('neg', standing({ balance: -3, tier: 'negative', canPost: false }));
  standings.set('zero', standing({ balance: 0 }));
  standings.set('plus', standing({ balance: 12, tier: 'trusted' }));
  standings.set('off', standing({ balance: -3, scoringEnabled: false }));
});

describe('Ethos rate limits', () => {
  it('apply to a negative account only', async () => {
    expect((await run('neg')).limiter).toHaveBeenCalledOnce();
    for (const id of ['zero', 'plus', 'off', 'unknown']) {
      const { limiter, next } = await run(id);
      expect(limiter, id).not.toHaveBeenCalled();
      expect(next, id).toHaveBeenCalledOnce();
    }
  });

  it('leave signed-out requests to the limits they already had', async () => {
    const { limiter, next } = await run(undefined);
    expect(limiter).not.toHaveBeenCalled();
    expect(next).toHaveBeenCalledOnce();
  });

  it('the link limit applies only to a post that carries a link', async () => {
    const withLink = { content: { text: 'read https://example.com/a' } };
    expect((await run('neg', withLink, bodyHasLinks)).limiter).toHaveBeenCalledOnce();
    expect(
      (await run('neg', { content: { text: 'hello' } }, bodyHasLinks)).limiter,
    ).not.toHaveBeenCalled();
    expect(
      (
        await run(
          'neg',
          { posts: [{ content: { text: 'a' } }, { content: { text: 'www.example.org' } }] },
          bodyHasLinks,
        )
      ).limiter,
    ).toHaveBeenCalledOnce();
  });
});
