/**
 * The `promotion` source, against a real database.
 *
 * What it guards is not that a promoted post is found, but everything a paid
 * post must NOT get past: content gates, a closed audience, a block, a repeat
 * within the day, a post already seen, and a promotion that is switched off,
 * unpaid, ahead of schedule, or being read by someone signed out.
 */

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'bun:test';
import { eq, inArray } from 'drizzle-orm';
import { MtnConfig, PostType, PostVisibility } from '@mention/shared-types';
import { closePostgres, connectPostgres, type Database } from '../db/postgres';
import { insertPostRecord } from '../db/posts/postRepository';
import type { PostRecordInput } from '../db/posts/postRecord';
import {
  confirmContribution,
  createPendingContribution,
  recordBoostImpression,
} from '../db/promotions/potRepository';
import { posts } from '../db/schema/posts';
import { postBoostPots } from '../db/schema/promotions';
import { userSettings } from '../db/schema/userProfile';
import { setImpressionPriceSource } from '../services/monetization/promotion/impressionPrice';
import { promotionSource } from '../mtn/feed/engine/sources/promotionSource';
import type { FeedEngineContext } from '../mtn/feed/engine/types';

let db: Database;
const created: string[] = [];
const RUN = `${process.pid}-${Date.now()}`;
const VIEWER = `promo-viewer-${RUN}`;
const PRICE = 100;
const FUNDED = 100_000;
const promotionConfig = MtnConfig.promotion as { enabled: boolean };
let seq = 0;

async function promoted(options: {
  overrides?: Partial<PostRecordInput>;
  author?: string;
  fund?: boolean;
}): Promise<{ postId: string; author: string }> {
  seq += 1;
  const author = options.author ?? `promo-author-${RUN}-${seq}`;
  const record = await insertPostRecord({
    oxyUserId: author,
    authorship: [{ oxyUserId: author, role: 'owner', status: 'accepted' }],
    type: PostType.TEXT,
    visibility: PostVisibility.PUBLIC,
    status: 'published',
    content: { variants: [{ source: 'author', text: 'a boosted post' }] },
    ...options.overrides,
  });
  created.push(record.id);
  if (options.fund !== false) {
    const contribution = await createPendingContribution({
      postId: record.id,
      contributorOxyUserId: `promo-payer-${RUN}`,
      amountFair: FUNDED,
    });
    await confirmContribution({ id: contribution.id, paymentRef: `inv-${RUN}-${seq}` });
  }
  return { postId: record.id, author };
}

function context(overrides: Partial<FeedEngineContext> = {}): FeedEngineContext {
  return { currentUserId: VIEWER, pageLimit: 30, ...overrides } as FeedEngineContext;
}

async function idsFor(ctx: FeedEngineContext): Promise<string[]> {
  const found = await promotionSource.gather(ctx, {}, 200);
  return found.map((candidate) => candidate.id).filter((id) => created.includes(id));
}

beforeAll(async () => {
  db = await connectPostgres();
});

beforeEach(() => {
  promotionConfig.enabled = true;
  setImpressionPriceSource({ priceFair: () => PRICE });
});

afterEach(async () => {
  promotionConfig.enabled = false;
  setImpressionPriceSource(null);
  if (created.length > 0) {
    // Promotions and their ledger cascade from the post.
    await db.delete(posts).where(inArray(posts.id, created));
    created.length = 0;
  }
});

afterAll(async () => {
  await closePostgres();
});

describe('promotion source', () => {
  it('puts a funded post in the pool, lifted because nothing is spent yet', async () => {
    const { postId } = await promoted({});
    const found = await promotionSource.gather(context(), {}, 200);
    const mine = found.find((candidate) => candidate.id === postId);

    expect(mine?.promotionBoost).toBeGreaterThan(1);
    expect(mine?.promotionBoost).toBeLessThanOrEqual(MtnConfig.promotion.maxMultiplier);
  });

  it('returns nothing when switched off, signed out, unfunded, paused, spent, or without a price', async () => {
    const funded = await promoted({});
    const unfunded = await promoted({ fund: false });
    const paused = await promoted({});
    const spent = await promoted({});
    await db
      .update(postBoostPots)
      .set({ deliveryPaused: true })
      .where(eq(postBoostPots.postId, paused.postId));
    await db
      .update(postBoostPots)
      .set({ spentFair: FUNDED - PRICE + 1 })
      .where(eq(postBoostPots.postId, spent.postId));

    expect(await idsFor(context())).toEqual([funded.postId]);
    expect(await idsFor(context())).not.toContain(unfunded.postId);
    expect(await idsFor(context({ currentUserId: undefined }))).toEqual([]);
    setImpressionPriceSource(null);
    expect(await idsFor(context())).toEqual([]);
    setImpressionPriceSource({ priceFair: () => PRICE });
    promotionConfig.enabled = false;
    expect(await idsFor(context())).toEqual([]);
  });

  it('never gets a post past a content gate or a closed audience', async () => {
    const sensitive = await promoted({
      overrides: { postClassification: { sensitive: true } as never },
    });
    const closed = await promoted({});
    await db
      .insert(userSettings)
      .values({ oxyUserId: closed.author, privacyProfileVisibility: 'private' });
    const fine = await promoted({});

    const ids = await idsFor(context());
    expect(ids).toEqual([fine.postId]);
    expect(ids).not.toContain(sensitive.postId);
    expect(ids).not.toContain(closed.postId);
    await db.delete(userSettings).where(eq(userSettings.oxyUserId, closed.author));
  });

  it('respects what this viewer has blocked, muted, seen, or already been counted for today', async () => {
    const blocked = await promoted({});
    const muted = await promoted({});
    const seen = await promoted({});
    const counted = await promoted({});
    const fresh = await promoted({});
    await recordBoostImpression({
      postId: counted.postId,
      viewerOxyUserId: VIEWER,
      at: new Date(),
      priceFair: PRICE,
    });

    const ids = await idsFor(
      context({
        viewerPrivacy: { blockedIds: [blocked.author] } as never,
        userBehavior: { mutedAuthors: [muted.author] } as never,
        seenPostIds: [seen.postId],
      }),
    );
    expect(ids).toEqual([fresh.postId]);
  });

  it('sits out a post that has spent well past its day budget', async () => {
    const ahead = await promoted({});
    const onPace = await promoted({});
    // Many distinct viewers today: each counted view costs the pot one price.
    for (let i = 0; i < 400; i += 1) {
      await recordBoostImpression({
        postId: ahead.postId,
        viewerOxyUserId: `promo-viewer-${RUN}-${i}`,
        at: new Date(),
        priceFair: PRICE,
      });
    }

    expect(await idsFor(context())).toEqual([onPace.postId]);
  });
});
