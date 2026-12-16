/**
 * Oxy's moderation directives carried out against real rows (design §1.5).
 *
 * The poller reads Oxy's feed from a durable cursor, applies each directive in order in ONE
 * transaction with its `applied_moderation_directives` row, and acknowledges it. Oxy itself is the
 * one fake: an `OxyModerationApi` that serves a list of directives and records every ack, because
 * everything Mention stores (posts, the cursor, the rows) is the real thing.
 */

import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { eq, inArray } from 'drizzle-orm';
import { decisionFixture } from '@crowdsource.you/core/testing';
import { applyDecisionEnforcement } from '../../../services/moderation/ModerationEnforcementService';
import { moderationEnforcements } from '../../../db/schema/moderation';

import { closePostgres, connectPostgres, getDb } from '../../../db/postgres';
import { deleteAccountEventCursor } from '../../../db/accountErasures/accountErasureRepository';
import { posts } from '../../../db/schema/posts';
import {
  appliedModerationDirectives,
  postGeoRestrictions,
} from '../../../db/schema/moderationDirectives';
import {
  DIRECTIVE_FEED,
  pollDirectives,
  reconcileActiveDirectives,
} from '../../../services/moderation/directives/ModerationDirectiveJob';
import { geoRestrictedPostIds } from '../../../services/moderation/directives/postGeoRestrictions';
import type { OxyModerationApi } from '../../../services/moderation/legal/oxyModerationClient';
import type {
  ModerationDirectiveAck,
  ModerationDirectiveView,
} from '../../../services/moderation/legal/oxyModerationContract';
import { clearPostScope, postScope, seedPost } from '../../helpers/postFixtures';
import { readAccountEventCursor } from '../../../db/accountErasures/accountErasureRepository';

const scope = postScope('moderation-directives');
const AUTHOR = scope.user('author');
/** Ids that sort in feed order (the real ones are uuid v7). */
let sequence = 0;
const directiveIds: string[] = [];

function directive(
  fields: Partial<ModerationDirectiveView> & Pick<ModerationDirectiveView, 'action' | 'entityId'>,
): ModerationDirectiveView {
  const id = `${scope.name}-${String(++sequence).padStart(6, '0')}`;
  directiveIds.push(id);
  return {
    id,
    entityType: 'post',
    scopeCountries: null,
    sourceType: 'content_claim',
    sourceId: 'claim-1',
    statementId: null,
    effectiveAt: new Date().toISOString(),
    expiresAt: null,
    supersedesId: null,
    acknowledgedAt: null,
    createdAt: new Date().toISOString(),
    ...fields,
  };
}

/** Oxy, as far as the poller sees it: the directives after a cursor, and every ack it was sent. */
function fakeOxy(feed: () => ModerationDirectiveView[], options: { failAckOf?: string } = {}) {
  const acks: Array<{ id: string; body: ModerationDirectiveAck }> = [];
  const api = {
    listDirectives: async (query: { after?: string; active?: boolean; limit?: number }) => {
      const all = feed().filter((d) => !query.after || d.id > query.after);
      const page = all.slice(0, query.limit ?? 100);
      return { directives: page, nextCursor: page.at(-1)?.id ?? null };
    },
    acknowledgeDirective: async (id: string, body: ModerationDirectiveAck) => {
      if (id === options.failAckOf) throw Object.assign(new Error('unavailable'), { status: 503 });
      acks.push({ id, body });
      return { id, acknowledged: true as const, statementId: `statement-of-${id}` };
    },
  } as unknown as OxyModerationApi;
  return { api, acks };
}

async function statusOf(postId: string) {
  const [row] = await getDb()
    .select({ status: posts.status })
    .from(posts)
    .where(eq(posts.id, postId));
  return row?.status;
}

beforeAll(async () => {
  await connectPostgres();
  await deleteAccountEventCursor(DIRECTIVE_FEED);
});

afterEach(async () => {
  await deleteAccountEventCursor(DIRECTIVE_FEED);
  await clearPostScope(scope);
  if (directiveIds.length)
    await getDb()
      .delete(appliedModerationDirectives)
      .where(inArray(appliedModerationDirectives.id, directiveIds.splice(0)));
});

afterAll(async () => {
  await closePostgres();
});

describe('the directive poller', () => {
  it('applies the feed in order, acknowledges with the author and files, and reads a redelivery as done', async () => {
    const restricted = await seedPost(scope, {
      oxyUserId: AUTHOR,
      content: {
        variants: [{ source: 'author', text: 'x', tag: 'en' }],
        media: [{ id: 'file-1', type: 'image' }],
      },
    });
    const territorial = await seedPost(scope, { oxyUserId: AUTHOR });
    const restrict = directive({
      action: 'restrict',
      entityId: restricted.id,
      statementId: 'statement-1',
    });
    const geo = directive({
      action: 'geo_restrict',
      entityId: territorial.id,
      scopeCountries: ['de', 'FR'],
    });
    const restore = directive({
      action: 'restore',
      entityId: restricted.id,
      supersedesId: restrict.id,
    });
    const missing = directive({ action: 'restrict', entityId: `${scope.name}-no-such-post` });
    const account = directive({ action: 'restrict', entityId: AUTHOR, entityType: 'account' });
    const expired = directive({
      action: 'restrict',
      entityId: territorial.id,
      expiresAt: new Date(Date.now() - 1000).toISOString(),
    });
    // Oxy serves the feed oldest first; a page that arrives out of order is still applied in id order.
    const feed = [restore, geo, restrict, missing, account, expired];
    const oxy = fakeOxy(() => feed);

    // The restrict is applied (and remembered) before the restore that undoes it.
    const read = await pollDirectives(oxy.api);

    expect(read.directives).toBe(6);
    expect(await statusOf(restricted.id)).toBe('published');
    expect(await statusOf(territorial.id)).toBe('published');
    expect(await readAccountEventCursor(DIRECTIVE_FEED)).toBe(expired.id);
    const ackOf = (d: ModerationDirectiveView) => oxy.acks.find((a) => a.id === d.id)?.body;
    expect(ackOf(restrict)).toMatchObject({
      outcome: 'applied',
      author: { userId: AUTHOR },
      files: [{ fileId: 'file-1' }],
    });
    expect(ackOf(restore)).toMatchObject({ outcome: 'applied', author: { userId: AUTHOR } });
    expect(ackOf(geo)).toMatchObject({ outcome: 'applied', author: { userId: AUTHOR } });
    expect(ackOf(missing)).toEqual({
      outcome: 'not_found',
      appliedAt: expect.any(String),
      files: [],
    });
    expect(ackOf(account)?.outcome).toBe('already');
    expect(ackOf(expired)?.outcome).toBe('already');
    // The statement Oxy answered with is stored beside the directive, for the author it named.
    const [stored] = await getDb()
      .select({ statementId: appliedModerationDirectives.statementId })
      .from(appliedModerationDirectives)
      .where(eq(appliedModerationDirectives.id, restrict.id));
    expect(stored.statementId).toBe(`statement-of-${restrict.id}`);

    // Territorial: the status did not change, the post is withheld in DE and FR only.
    expect(await geoRestrictedPostIds([territorial.id], 'DE')).toEqual(new Set([territorial.id]));
    expect(await geoRestrictedPostIds([territorial.id], 'FR')).toEqual(new Set([territorial.id]));
    expect(await geoRestrictedPostIds([territorial.id], 'ES')).toEqual(new Set());
    expect(await geoRestrictedPostIds([territorial.id], null)).toEqual(new Set());

    // Nothing new in the feed: nothing is read twice.
    oxy.acks.length = 0;
    await pollDirectives(oxy.api);
    expect(oxy.acks).toHaveLength(0);

    // A cursor that was lost re-reads everything: no effect is repeated, every directive is acknowledged
    // again with what it answered the first time (a restrict is not applied over its own restore).
    await deleteAccountEventCursor(DIRECTIVE_FEED);
    await pollDirectives(oxy.api);
    expect(oxy.acks).toHaveLength(6);
    expect(ackOf(restrict)?.outcome).toBe('applied');
    expect(await statusOf(restricted.id)).toBe('published');

    // The restore of a geo restriction lifts it, and the status was never touched.
    const lift = directive({
      action: 'restore',
      entityId: territorial.id,
      supersedesId: geo.id,
    });
    feed.push(lift);
    await pollDirectives(oxy.api);
    expect(await geoRestrictedPostIds([territorial.id], 'DE')).toEqual(new Set());
    const [row] = await getDb()
      .select({ liftedAt: postGeoRestrictions.liftedAt })
      .from(postGeoRestrictions)
      .where(eq(postGeoRestrictions.directiveId, geo.id));
    expect(row.liftedAt).toBeInstanceOf(Date);
  });

  it('keeps a post restricted while another directive still restricts it', async () => {
    const post = await seedPost(scope, { oxyUserId: AUTHOR });
    const first = directive({ action: 'restrict', entityId: post.id });
    const second = directive({ action: 'restrict', entityId: post.id });
    const liftFirst = directive({
      action: 'restore',
      entityId: post.id,
      supersedesId: first.id,
    });
    const liftSecond = directive({
      action: 'restore',
      entityId: post.id,
      supersedesId: second.id,
    });
    const feed = [first, second, liftFirst];
    const oxy = fakeOxy(() => feed);

    await pollDirectives(oxy.api);
    expect(await statusOf(post.id)).toBe('restricted');

    feed.push(liftSecond);
    await pollDirectives(oxy.api);
    expect(await statusOf(post.id)).toBe('published');
  });

  it("does not let a jury's restore lift a post an Oxy order restricts", async () => {
    const post = await seedPost(scope, { oxyUserId: AUTHOR });
    const order = directive({ action: 'restrict', entityId: post.id });
    const feed = [order];
    const oxy = fakeOxy(() => feed);
    await pollDirectives(oxy.api);
    expect(await statusOf(post.id)).toBe('restricted');

    const correction = {
      ...decisionFixture({ outcome: 'no_violation', revision: 1 }),
      id: `${scope.name}-appeal-${post.id}`,
    };
    const appeal = () =>
      applyDecisionEnforcement({
        decision: correction,
        caseId: correction.caseId,
        subject: { type: 'post', id: post.id },
        mode: 'automatic',
      });
    try {
      await appeal();
      expect(await statusOf(post.id)).toBe('restricted');

      // Only the order's own restore lifts it.
      feed.push(directive({ action: 'restore', entityId: post.id, supersedesId: order.id }));
      await pollDirectives(oxy.api);
      expect(await statusOf(post.id)).toBe('published');
    } finally {
      await getDb()
        .delete(moderationEnforcements)
        .where(eq(moderationEnforcements.decisionId, correction.id));
    }
  });

  it('stops at a directive it could not acknowledge and reads it again', async () => {
    const [a, b] = [await seedPost(scope, { oxyUserId: AUTHOR }), await seedPost(scope, {})];
    const first = directive({ action: 'restrict', entityId: a.id });
    const second = directive({ action: 'restrict', entityId: b.id });
    const flaky = fakeOxy(() => [first, second], { failAckOf: second.id });

    await expect(pollDirectives(flaky.api)).rejects.toThrow(/acknowledgement failed/);
    // The first is done and behind the cursor; the second is applied here but not yet acknowledged.
    expect(await readAccountEventCursor(DIRECTIVE_FEED)).toBe(first.id);
    expect(await statusOf(b.id)).toBe('restricted');

    const healthy = fakeOxy(() => [first, second]);
    await pollDirectives(healthy.api);
    expect(healthy.acks.map((ack) => ack.id)).toEqual([second.id]);
    expect(healthy.acks[0].body.outcome).toBe('applied');
  });

  it('reconciles what Oxy lists as in force: applies a missing one, acknowledges an unacknowledged one again', async () => {
    const [missed, heldOnly] = [
      await seedPost(scope, { oxyUserId: AUTHOR }),
      await seedPost(scope, { oxyUserId: AUTHOR }),
    ];
    const never = directive({ action: 'restrict', entityId: missed.id });
    const unacked = directive({
      action: 'geo_restrict',
      entityId: heldOnly.id,
      scopeCountries: ['IT'],
    });
    // `unacked` was applied here, but Oxy never saw the acknowledgement.
    await pollDirectives(fakeOxy(() => [unacked]).api);
    await deleteAccountEventCursor(DIRECTIVE_FEED);
    const oxy = fakeOxy(() => [never, unacked]);

    const result = await reconcileActiveDirectives(oxy.api);

    expect(result).toMatchObject({ seen: 2, applied: 1, reacknowledged: 1 });
    expect(await statusOf(missed.id)).toBe('restricted');
    expect(oxy.acks.map((ack) => ack.id).sort()).toEqual([never.id, unacked.id].sort());
  });
});

describe('the migration', () => {
  it('refuses an empty country list, keeps one restriction per directive, and goes with its post', async () => {
    const post = await seedPost(scope, { oxyUserId: AUTHOR });
    const held = directive({ action: 'geo_restrict', entityId: post.id, scopeCountries: ['DE'] });
    await pollDirectives(fakeOxy(() => [held]).api);

    await expect(
      getDb()
        .insert(postGeoRestrictions)
        .values({ postId: post.id, countries: [], directiveId: held.id }),
    ).rejects.toThrow();
    await getDb().delete(posts).where(eq(posts.id, post.id));
    expect(
      await getDb()
        .select({ id: postGeoRestrictions.id })
        .from(postGeoRestrictions)
        .where(eq(postGeoRestrictions.directiveId, held.id)),
    ).toHaveLength(0);
  });
});
