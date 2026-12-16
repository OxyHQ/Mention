import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { EthosStanding } from '../../services/ethos/standing';

const state = { scoring: true };
const standings = new Map<string, EthosStanding>();
const read = vi.fn();
vi.mock('../../services/ethos/standing', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../services/ethos/standing')>();
  return {
    ...actual,
    ethosScoringEnabled: vi.fn(async () => state.scoring),
    getEthosStanding: vi.fn(async (id: string) => {
      read(id);
      return standings.get(id) ?? actual.openStanding(id);
    }),
  };
});

import { markEthosFolded } from '../../services/ethos/folding';

const standing = (balance: number): EthosStanding => ({
  userId: 'x',
  scoringEnabled: true,
  balance,
  tier: balance < 0 ? 'negative' : 'new',
  canPost: balance >= 0,
  features: { links: true, dmStrangers: true, createCommunity: true },
  appealUrl: null,
});

type Reply = {
  id: string;
  user: { id: string; isFederated?: boolean };
  pinned?: boolean;
  ethosFolded?: boolean;
};
const reply = (id: string, author: string, extra: Partial<Reply> = {}): Reply => ({
  id,
  user: { id: author },
  ...extra,
});

beforeEach(() => {
  state.scoring = true;
  standings.clear();
  read.mockClear();
  standings.set('neg', standing(-2));
  standings.set('zero', standing(0));
  standings.set('plus', standing(10));
});

describe('thread replies folded by Ethos', () => {
  it('marks replies of negative-Ethos authors, and only those', async () => {
    const items = [reply('1', 'neg'), reply('2', 'zero'), reply('3', 'plus'), reply('4', 'neg')];
    await markEthosFolded(items, 'viewer');
    expect(items.map((item) => item.ethosFolded === true)).toEqual([true, false, false, true]);
  });

  it("never folds the reader's own reply, a pinned one, or a federated author's", async () => {
    const items = [
      reply('1', 'neg'),
      reply('2', 'neg', { pinned: true }),
      { ...reply('3', 'neg'), user: { id: 'neg', isFederated: true } },
      reply('4', 'other-neg'),
    ];
    standings.set('other-neg', standing(-1));
    await markEthosFolded(items, 'neg');
    expect(items.map((item) => item.ethosFolded === true)).toEqual([false, false, false, true]);
  });

  it("does nothing, and reads nobody's standing, while scoring is off", async () => {
    state.scoring = false;
    const items = [reply('1', 'neg')];
    await markEthosFolded(items, 'viewer');
    expect(items[0].ethosFolded).toBeUndefined();
    expect(read).not.toHaveBeenCalled();
  });

  it('folds nothing when Oxy cannot say anything about an author', async () => {
    const items = [reply('1', 'unknown')];
    await markEthosFolded(items, 'viewer');
    expect(items[0].ethosFolded).toBeUndefined();
  });
});
