import { randomUUID } from 'node:crypto';
import type { PostUser } from '@mention/shared-types';
import { inArray } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const peable = vi.hoisted(() => ({ walletOf: vi.fn() }));
vi.mock('../../services/tips/peableTipGateway', () => ({
  peableTipGateway: { walletOf: peable.walletOf },
}));
vi.mock('../../db/tips/tipRepository', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../db/tips/tipRepository')>();
  return { ...real, findTipDecliningIds: vi.fn(real.findTipDecliningIds) };
});

import { closePostgres, connectPostgres, type Database } from '../../db/postgres';
import { findTipDecliningIds, setAcceptsTips } from '../../db/tips/tipRepository';
import { userSettings } from '../../db/schema/userProfile';
import {
  invalidateTipEligibility,
  resetTipEligibility,
  showsTipAction,
  stampTipEligibility,
  tipAcceptingIds,
} from '../../services/tips/tipEligibility';
import { resetTipWalletCache, walletOf } from '../../services/tips/tipWallet';

let db: Database;
const created: string[] = [];

async function native(accepting = true) {
  const id = `oxy-eligible-${randomUUID()}`;
  created.push(id);
  if (!accepting) await setAcceptsTips(id, false);
  return id;
}

const author = (id: string, extra: Partial<PostUser> = {}): PostUser =>
  ({ id, username: `u-${id.slice(-6)}`, name: {}, ...extra }) as PostUser;

beforeAll(async () => {
  db = await connectPostgres();
});
beforeEach(() => {
  resetTipEligibility();
  resetTipWalletCache();
  vi.mocked(findTipDecliningIds).mockClear();
});
afterEach(async () => {
  if (created.length) await db.delete(userSettings).where(inArray(userSettings.oxyUserId, created));
  created.length = 0;
});
afterAll(async () => {
  await closePostgres();
});

describe('who takes tips', () => {
  it('is everyone who has not switched them off, with nothing linked or opted in', async () => {
    const on = await native();
    const off = await native(false);
    const taking = await tipAcceptingIds([on, off, 'oxy-never-opened-settings']);
    expect([...taking].sort()).toEqual([on, 'oxy-never-opened-settings'].sort());
  });

  it('stamps tipsEnabled on accepting authors only, without touching the shared summaries', async () => {
    const on = await native();
    const off = await native(false);
    const users = new Map([
      [on, author(on)],
      [off, author(off)],
    ]);
    const stamped = await stampTipEligibility(users);
    expect(stamped.get(on)?.tipsEnabled).toBe(true);
    expect(stamped.get(off)?.tipsEnabled).toBeUndefined();
    expect(users.get(on)?.tipsEnabled).toBeUndefined();
  });

  it('skips accounts that cannot have a wallet here: unresolved and remote authors', async () => {
    const remote = author('remote-1', { isFederated: true });
    const unresolved = author('ghost-1', { username: '' });
    const users = new Map([
      ['a', remote],
      ['b', unresolved],
    ]);
    expect(await stampTipEligibility(users)).toBe(users);
    expect(findTipDecliningIds).not.toHaveBeenCalled();
  });

  it('asks the database once per page and remembers the answer for a moment', async () => {
    const ids = [await native(), `oxy-x-${randomUUID()}`];
    await tipAcceptingIds(ids);
    await tipAcceptingIds(ids);
    expect(findTipDecliningIds).toHaveBeenCalledTimes(1);
    expect(findTipDecliningIds).toHaveBeenCalledWith(ids);
  });

  it('shows a creator’s own switch at once on this task', async () => {
    const id = await native();
    expect((await tipAcceptingIds([id])).has(id)).toBe(true);
    await setAcceptsTips(id, false);
    expect((await tipAcceptingIds([id])).has(id)).toBe(true);
    invalidateTipEligibility(id);
    expect((await tipAcceptingIds([id])).has(id)).toBe(false);
  });

  it('never fails or stalls a page when the read fails, and does not remember the failure', async () => {
    const id = await native();
    vi.mocked(findTipDecliningIds).mockRejectedValueOnce(new Error('pool exhausted'));
    const users = new Map([[id, author(id)]]);
    expect(await stampTipEligibility(users)).toBe(users);
    expect((await tipAcceptingIds([id])).has(id)).toBe(true);
  });
});

describe('who has a wallet', () => {
  const ready = (source: 'identity' | 'registered') => async () => ({
    status: 'ready' as const,
    source,
  });
  const none = async () => ({ status: 'missing' as const, source: null });

  it('is what Peable says: an identity key, a registered one, or none', async () => {
    expect(await walletOf('a', ready('identity'))).toEqual({ state: 'ready', source: 'identity' });
    expect(await walletOf('b', ready('registered'))).toEqual({
      state: 'ready',
      source: 'registered',
    });
    expect(await walletOf('c', none)).toEqual({ state: 'missing', source: null });
  });

  it('is unknown, never a guess, when Peable cannot be asked, and is asked again at once', async () => {
    const down = async () => {
      throw new Error('peable down');
    };
    expect((await walletOf('a', down)).state).toBe('unknown');
    expect((await walletOf('a', ready('identity'))).state).toBe('ready');
  });

  it('shows a wallet the moment its owner’s device registers it when asked fresh', async () => {
    let made = false;
    const read = async () =>
      made
        ? { status: 'ready' as const, source: 'registered' as const }
        : { status: 'missing' as const, source: null };
    expect((await walletOf('a', read)).state).toBe('missing');
    made = true;
    expect((await walletOf('a', read, { fresh: true })).state).toBe('ready');
  });

  it('shows the Tip action only for an account that takes tips AND has a wallet', async () => {
    const on = await native();
    const off = await native(false);
    const walletless = await native();
    peable.walletOf.mockImplementation(async (id: string) =>
      id === walletless
        ? { status: 'missing', source: null }
        : { status: 'ready', source: 'identity' },
    );
    expect(await showsTipAction(on)).toBe(true);
    expect(await showsTipAction(off)).toBe(false);
    expect(await showsTipAction(walletless)).toBe(false);
  });
});
