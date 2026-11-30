/**
 * The pot of a post: money moves only on a confirmed payment, delivery cannot spend what was not
 * paid in, and nothing is priced without a rate.
 */

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'bun:test';
import { inArray } from 'drizzle-orm';
import { MtnConfig, PostType, PostVisibility } from '@mention/shared-types';
import { closePostgres, connectPostgres, type Database } from '../db/postgres';
import { insertPostRecord } from '../db/posts/postRepository';
import {
  cancelPendingContribution,
  confirmContribution,
  createPendingContribution,
  getPotBalance,
  spendFromPot,
} from '../db/promotions/potRepository';
import { posts } from '../db/schema/posts';
import { boostPotView, startContribution } from '../services/monetization/promotion/boostPot';
import { FAIR_MINOR_UNITS, setFairRateSource } from '../services/monetization/promotion/fairRates';

let db: Database;
const created: string[] = [];
const RUN = `${process.pid}-${Date.now()}`;
const config = MtnConfig.promotion as { enabled: boolean };
let seq = 0;

async function post() {
  seq += 1;
  const oxyUserId = `pot-author-${RUN}-${seq}`;
  const record = await insertPostRecord({
    oxyUserId,
    authorship: [{ oxyUserId, role: 'owner', status: 'accepted' }],
    type: PostType.TEXT,
    visibility: PostVisibility.PUBLIC,
    status: 'published',
    content: { variants: [{ source: 'author', text: 'pot fixture' }] },
  });
  created.push(record.id);
  return record.id;
}

const FAIR = FAIR_MINOR_UNITS;
/** 1 FAIR = 0.5 EUR and 2 USD: a 5 EUR minimum is 10 FAIR. */
const rates = { fiatPerFair: async (c: string) => ({ EUR: 0.5, USD: 2 })[c] ?? null };

beforeAll(async () => {
  db = await connectPostgres();
});
beforeEach(() => {
  config.enabled = true;
  setFairRateSource(rates);
});
afterEach(async () => {
  config.enabled = false;
  setFairRateSource(null);
  if (created.length > 0) {
    await db.delete(posts).where(inArray(posts.id, created));
    created.length = 0;
  }
});
afterAll(async () => {
  await closePostgres();
});

describe('the money of a pot', () => {
  it('grows only when a contribution is confirmed, and only once', async () => {
    const postId = await post();
    const pending = await createPendingContribution({
      postId,
      contributorOxyUserId: 'someone',
      amountFair: 10 * FAIR,
    });
    expect(await getPotBalance(postId)).toBeNull();

    expect(await confirmContribution({ id: pending.id, paymentRef: `inv-${RUN}-1` })).toBe(true);
    expect(await confirmContribution({ id: pending.id, paymentRef: `inv-${RUN}-1` })).toBe(false);
    expect((await getPotBalance(postId))?.remainingFair).toBe(10 * FAIR);
  });

  it('adds contributions from different people to the same pot', async () => {
    const postId = await post();
    for (const [i, who] of ['a', 'b'].entries()) {
      const c = await createPendingContribution({
        postId,
        contributorOxyUserId: who,
        amountFair: 10 * FAIR,
      });
      await confirmContribution({ id: c.id, paymentRef: `inv-${RUN}-multi-${i}` });
    }
    expect((await getPotBalance(postId))?.fundedFair).toBe(20 * FAIR);
  });

  it('cannot be confirmed after it was canceled, and only its owner cancels it', async () => {
    const postId = await post();
    const c = await createPendingContribution({
      postId,
      contributorOxyUserId: 'me',
      amountFair: 10 * FAIR,
    });
    expect(await cancelPendingContribution({ id: c.id, contributorOxyUserId: 'other' })).toBe(
      false,
    );
    expect(await cancelPendingContribution({ id: c.id, contributorOxyUserId: 'me' })).toBe(true);
    expect(await confirmContribution({ id: c.id, paymentRef: `inv-${RUN}-2` })).toBe(false);
    expect(await getPotBalance(postId)).toBeNull();
  });

  it('spends no more than is left', async () => {
    const postId = await post();
    const c = await createPendingContribution({
      postId,
      contributorOxyUserId: 'me',
      amountFair: 10 * FAIR,
    });
    await confirmContribution({ id: c.id, paymentRef: `inv-${RUN}-3` });

    expect(await spendFromPot(postId, 4 * FAIR)).toBe(4 * FAIR);
    expect(await spendFromPot(postId, 10 * FAIR)).toBe(6 * FAIR);
    expect(await spendFromPot(postId, 1)).toBe(0);
    expect((await getPotBalance(postId))?.remainingFair).toBe(0);
  });
});

describe('starting a contribution', () => {
  const start = (postId: string, amount: number, currency: string) =>
    startContribution({
      contributorOxyUserId: 'contributor',
      contributorIsProtected: false,
      postId,
      amount,
      currency,
    });

  it('lets anyone add to a post that is not theirs, in the currency they read', async () => {
    const postId = await post();
    const result = await start(postId, 6, 'EUR');
    expect(result).toMatchObject({ ok: true });
    if (result.ok) {
      expect(result.contribution.amountFair).toBe(12 * FAIR);
      expect(result.contribution.status).toBe('pending_payment');
    }
  });

  it('refuses less than the minimum, in whatever currency it was typed', async () => {
    const postId = await post();
    expect(await start(postId, 4.99, 'EUR')).toMatchObject({ ok: false, reason: 'below-minimum' });
    expect(await start(postId, 9, 'FAIR')).toMatchObject({ ok: false, reason: 'below-minimum' });
    expect(await start(postId, 10, 'FAIR')).toMatchObject({ ok: true });
  });

  it('prices nothing without a rate', async () => {
    const postId = await post();
    setFairRateSource(null);
    expect(await start(postId, 50, 'FAIR')).toMatchObject({
      ok: false,
      reason: 'rates-unavailable',
    });
  });

  it('is nothing while the feature is off', async () => {
    const postId = await post();
    config.enabled = false;
    expect(await start(postId, 50, 'EUR')).toMatchObject({ ok: false, reason: 'disabled' });
  });

  it('shows what is left in the viewer currency, and in FAIR alone when the currency has no rate', async () => {
    const postId = await post();
    const c = await createPendingContribution({
      postId,
      contributorOxyUserId: 'me',
      amountFair: 10 * FAIR,
    });
    await confirmContribution({ id: c.id, paymentRef: `inv-${RUN}-4` });
    await spendFromPot(postId, 4 * FAIR);

    expect(await boostPotView(postId, 'USD')).toMatchObject({
      remainingFair: 6 * FAIR,
      remaining: { currency: 'USD', amount: 12 },
    });
    expect((await boostPotView(postId, 'JPY')).remaining).toBeNull();
  });
});
