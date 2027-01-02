import { randomUUID } from 'node:crypto';
import type { PostUser } from '@mention/shared-types';
import { eq, inArray } from 'drizzle-orm';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../db/tips/tipRepository', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../db/tips/tipRepository')>();
  return { ...real, findReceivingCreatorIds: vi.fn(real.findReceivingCreatorIds) };
});

import { closePostgres, connectPostgres, type Database } from '../../db/postgres';
import { findReceivingCreatorIds } from '../../db/tips/tipRepository';
import { creatorTipAccounts } from '../../db/schema/tips';
import {
  invalidateTipEligibility,
  receivingCreatorIds,
  resetTipEligibility,
  stampTipEligibility,
} from '../../services/tips/tipEligibility';

let db: Database;
const created: string[] = [];

async function creator(state: 'pending' | 'active', enabled = true) {
  const id = `oxy-eligible-${randomUUID()}`;
  created.push(id);
  await db.insert(creatorTipAccounts).values({
    oxyUserId: id,
    peableAccountId: `ca_${randomUUID().replace(/-/g, '')}`,
    network: 'testnet',
    state,
    enabled,
    confirmedAt: state === 'active' ? new Date() : null,
  });
  return id;
}

const author = (id: string, extra: Partial<PostUser> = {}): PostUser =>
  ({ id, username: `u-${id.slice(-6)}`, name: {}, ...extra }) as PostUser;

beforeAll(async () => {
  db = await connectPostgres();
});
beforeEach(() => {
  resetTipEligibility();
  vi.mocked(findReceivingCreatorIds).mockClear();
});
afterEach(async () => {
  if (created.length)
    await db.delete(creatorTipAccounts).where(inArray(creatorTipAccounts.oxyUserId, created));
  created.length = 0;
});
afterAll(async () => {
  await closePostgres();
});

describe('who receives tips', () => {
  it('is a creator with a confirmed wallet and tips switched on, and nobody else', async () => {
    const active = await creator('active');
    const pending = await creator('pending');
    const off = await creator('active', false);
    const receiving = await receivingCreatorIds([active, pending, off, 'oxy-never-opted-in']);
    expect([...receiving]).toEqual([active]);
  });

  it('stamps tipsEnabled on receiving authors only, without touching the shared summaries', async () => {
    const active = await creator('active');
    const plain = `oxy-plain-${randomUUID()}`;
    const users = new Map([
      [active, author(active)],
      [plain, author(plain)],
    ]);
    const stamped = await stampTipEligibility(users);
    expect(stamped.get(active)?.tipsEnabled).toBe(true);
    expect(stamped.get(plain)?.tipsEnabled).toBeUndefined();
    expect(users.get(active)?.tipsEnabled).toBeUndefined();
  });

  it('skips accounts that cannot have a link here: unresolved and remote authors', async () => {
    const remote = author('remote-1', { isFederated: true });
    const unresolved = author('ghost-1', { username: '' });
    expect(
      await stampTipEligibility(
        new Map([
          ['a', remote],
          ['b', unresolved],
        ]),
      ),
    ).toBeTruthy();
    expect(findReceivingCreatorIds).not.toHaveBeenCalled();
  });

  it('asks the database once per page and remembers the answer for a moment', async () => {
    const active = await creator('active');
    const ids = [active, `oxy-x-${randomUUID()}`];
    await receivingCreatorIds(ids);
    await receivingCreatorIds(ids);
    expect(findReceivingCreatorIds).toHaveBeenCalledTimes(1);
    expect(findReceivingCreatorIds).toHaveBeenCalledWith(ids);
  });

  it('shows a creator’s own switch at once on this task', async () => {
    const active = await creator('active');
    expect((await receivingCreatorIds([active])).has(active)).toBe(true);
    await db
      .update(creatorTipAccounts)
      .set({ enabled: false })
      .where(eq(creatorTipAccounts.oxyUserId, active));
    expect((await receivingCreatorIds([active])).has(active)).toBe(true);
    invalidateTipEligibility(active);
    expect((await receivingCreatorIds([active])).has(active)).toBe(false);
  });

  it('never fails or stalls a page when the read fails, and does not remember the failure', async () => {
    const active = await creator('active');
    vi.mocked(findReceivingCreatorIds).mockRejectedValueOnce(new Error('pool exhausted'));
    const users = new Map([[active, author(active)]]);
    const unchanged = await stampTipEligibility(users);
    expect(unchanged).toBe(users);
    expect((await receivingCreatorIds([active])).has(active)).toBe(true);
  });
});
