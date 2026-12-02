/**
 * The upkeep of pots: an abandoned checkout is cancelled, a paid one is left alone, and the job
 * does nothing while the feature is off.
 */

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'bun:test';
import { eq, inArray } from 'drizzle-orm';
import { MtnConfig, PostType, PostVisibility } from '@mention/shared-types';
import { closePostgres, connectPostgres, type Database } from '../db/postgres';
import { insertPostRecord } from '../db/posts/postRepository';
import { confirmContribution, createPendingContribution } from '../db/promotions/potRepository';
import { posts } from '../db/schema/posts';
import { postBoostContributions } from '../db/schema/promotions';
import {
  PENDING_PAYMENT_TTL_MS,
  PromotionLifecycleJob,
  settlePromotions,
} from '../services/monetization/promotion/lifecycle';

let db: Database;
const created: string[] = [];
const RUN = `${process.pid}-${Date.now()}`;
const config = MtnConfig.promotion as { enabled: boolean };

async function pendingContribution(ageMs: number) {
  const author = `life-author-${RUN}-${created.length}`;
  const record = await insertPostRecord({
    oxyUserId: author,
    authorship: [{ oxyUserId: author, role: 'owner', status: 'accepted' }],
    type: PostType.TEXT,
    visibility: PostVisibility.PUBLIC,
    status: 'published',
    content: { variants: [{ source: 'author', text: 'lifecycle fixture' }] },
  });
  created.push(record.id);
  const contribution = await createPendingContribution({
    postId: record.id,
    contributorOxyUserId: 'someone',
    amountFair: 1_000,
  });
  await db
    .update(postBoostContributions)
    .set({ createdAt: new Date(Date.now() - ageMs) })
    .where(eq(postBoostContributions.id, contribution.id));
  return contribution;
}

const statusOf = async (id: string) =>
  (
    await db
      .select({ status: postBoostContributions.status })
      .from(postBoostContributions)
      .where(eq(postBoostContributions.id, id))
  )[0]?.status;

beforeAll(async () => {
  db = await connectPostgres();
});
beforeEach(() => {
  config.enabled = true;
});
afterEach(async () => {
  config.enabled = false;
  if (created.length > 0) {
    await db.delete(posts).where(inArray(posts.id, created));
    created.length = 0;
  }
});
afterAll(async () => {
  await closePostgres();
});

describe('settling pots', () => {
  it('cancels an abandoned checkout and leaves a fresh one and a paid one', async () => {
    const stale = await pendingContribution(PENDING_PAYMENT_TTL_MS + 60_000);
    const fresh = await pendingContribution(60_000);
    const paid = await pendingContribution(PENDING_PAYMENT_TTL_MS + 60_000);
    await confirmContribution({ id: paid.id, paymentRef: `inv-${RUN}-life` });

    const result = await settlePromotions(new Date());

    expect(result.expired).toBeGreaterThanOrEqual(1);
    expect(await statusOf(stale.id)).toBe('canceled');
    expect(await statusOf(fresh.id)).toBe('pending_payment');
    expect(await statusOf(paid.id)).toBe('paid');
  });

  it('is idempotent', async () => {
    await pendingContribution(PENDING_PAYMENT_TTL_MS + 60_000);
    await settlePromotions(new Date());
    expect((await settlePromotions(new Date())).expired).toBe(0);
  });

  it('does nothing while the feature is off', async () => {
    const stale = await pendingContribution(PENDING_PAYMENT_TTL_MS + 60_000);
    config.enabled = false;

    expect(await new PromotionLifecycleJob().tick()).toBeNull();
    expect(await statusOf(stale.id)).toBe('pending_payment');
  });
});
