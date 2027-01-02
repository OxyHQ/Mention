import { randomUUID } from 'node:crypto';
import type { PostUser } from '@mention/shared-types';
import { inArray } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const oxy = vi.hoisted(() => ({ resolveDid: vi.fn() }));
vi.mock('../../utils/oxyHelpers', () => ({
  getServiceOxyClient: () => ({ identity: { resolveDid: oxy.resolveDid } }),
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
import { resetTipWalletCache, walletStateOf, type DidReader } from '../../services/tips/tipWallet';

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
  const didWith =
    (methods: Array<{ id: string; type: string; publicKeyHex?: string }>): DidReader =>
    async () => ({ verificationMethod: methods });
  const key = {
    id: 'did:oxy:u#key-1',
    type: 'EcdsaSecp256k1VerificationKey2019',
    publicKeyHex: '02ab',
  };

  it('is an account whose DID publishes its own identity key as #key-1, the rule Peable pays by', async () => {
    expect(await walletStateOf('a', didWith([key]))).toBe('ready');
    expect(await walletStateOf('b', didWith([]))).toBe('missing');
    // A linked device's key is not the account's own, and a key of another type is no wallet.
    expect(await walletStateOf('c', didWith([{ ...key, id: 'did:oxy:u#key-2' }]))).toBe('missing');
    expect(
      await walletStateOf('d', didWith([{ ...key, type: 'Ed25519VerificationKey2020' }])),
    ).toBe('missing');
  });

  it('is unknown, never a guess, when Oxy cannot be asked, and is asked again at once', async () => {
    const down: DidReader = async () => {
      throw new Error('oxy down');
    };
    expect(await walletStateOf('a', down)).toBe('unknown');
    expect(await walletStateOf('a', didWith([key]))).toBe('ready');
  });

  it('shows a wallet the moment its owner creates it when asked fresh', async () => {
    let published = false;
    const read: DidReader = async () => ({ verificationMethod: published ? [key] : [] });
    expect(await walletStateOf('a', read)).toBe('missing');
    published = true;
    expect(await walletStateOf('a', read, { fresh: true })).toBe('ready');
  });

  it('shows the Tip action only for an account that takes tips AND has a wallet', async () => {
    const on = await native();
    const off = await native(false);
    const walletless = await native();
    oxy.resolveDid.mockImplementation(async (id: string) => ({
      verificationMethod: id === walletless ? [] : [key],
    }));
    expect(await showsTipAction(on)).toBe(true);
    expect(await showsTipAction(off)).toBe(false);
    expect(await showsTipAction(walletless)).toBe(false);
  });
});
