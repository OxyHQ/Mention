/**
 * People as trends, over real rows: who is counted, who may be shown, and the
 * two gates (Oxy's, and the person's own switch) that both have to pass. Oxy is
 * the only thing faked, and it is faked as what it is: a function that answers
 * the subset of accounts that may be shown.
 */

import { sql } from 'drizzle-orm';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { connectPostgres, getDb } from '../../db/postgres';
import { trending } from '../../db/schema/discovery';
import { posts } from '../../db/schema/posts';
import { userSettings } from '../../db/schema/userProfile';
import { updateUserSettings } from '../../db/userProfile/userSettingsRepository';
import {
  aggregatePeople,
  buildPeopleTrends,
  loadTrendOptOuts,
  PeopleServingGate,
  selectPeople,
  TREND_PEOPLE_MAX,
  TREND_PEOPLE_MIN_MENTIONERS,
  type EligibilityReader,
} from '../../services/trending/trendPeople';
import { removePersonFromTrends } from '../../services/trending/trendPeopleRemoval';
import { clearPostScope, postScope, seedPost } from '../helpers/postFixtures';

const scope = postScope('trendPeople');
const recentStart = new Date(Date.now() - 2 * 60 * 60 * 1000);
// The aggregation's window predicate is the caller's; here, the suite's own posts.
const windowMatch = sql`${posts.oxyUserId} like ${'oxy-trendPeople-%'} and ${posts.status} = 'published'`;
const everyone: EligibilityReader = {
  accountsEligibleForTrends: async (ids) => new Set(ids),
};

/** `mentioners` distinct accounts each post once, mentioning `person`. */
async function mentionedBy(person: string, mentioners: number, postsEach = 1): Promise<void> {
  for (let m = 0; m < mentioners; m += 1) {
    for (let p = 0; p < postsEach; p += 1) {
      await seedPost(scope, { oxyUserId: scope.user(`m${m}`), mentions: [person] });
    }
  }
}

beforeAll(async () => {
  await connectPostgres();
});
afterEach(async () => {
  await clearPostScope(scope);
  await getDb().delete(trending).where(sql`${trending.name} like 'oxy-trendPeople-%'`);
  await getDb().delete(userSettings).where(sql`${userSettings.oxyUserId} like 'oxy-trendPeople-%'`);
});

describe('aggregatePeople', () => {
  it('counts distinct mentioners, caps each one, and never counts a self-mention', async () => {
    const person = scope.user('star');
    await mentionedBy(person, TREND_PEOPLE_MIN_MENTIONERS);
    // The person mentioning themselves is not evidence that others are.
    await seedPost(scope, { oxyUserId: person, mentions: [person] });
    // One account mentioning them twenty times is one mentioner, capped.
    for (let i = 0; i < 20; i += 1) {
      await seedPost(scope, { oxyUserId: scope.user('spammer'), mentions: [person] });
    }

    const [found] = await aggregatePeople(windowMatch, recentStart);
    expect(found.accountId).toBe(person);
    expect(found.measurement.authorCount).toBe(TREND_PEOPLE_MIN_MENTIONERS + 1);
    // Five single mentions plus the spammer's capped contribution, nothing from the self-mention.
    expect(found.measurement.volume).toBeLessThan(TREND_PEOPLE_MIN_MENTIONERS + 20);
  });

  it('needs enough different people: four mentioners is not a trend', async () => {
    await mentionedBy(scope.user('almost'), TREND_PEOPLE_MIN_MENTIONERS - 1, 3);
    expect(await aggregatePeople(windowMatch, recentStart)).toEqual([]);
  });
});

describe('who is shown', () => {
  const candidate = (accountId: string, volume: number, recentVolume: number) => ({
    accountId,
    measurement: {
      term: accountId,
      volume,
      recentVolume,
      authorCount: volume,
      requiredAuthorCount: TREND_PEOPLE_MIN_MENTIONERS,
    },
  });

  it('shows only what Oxy says may be shown, and nobody who switched it off', async () => {
    const shown = scope.user('shown');
    const minor = scope.user('minor');
    const optedOut = scope.user('optedout');
    await updateUserSettings(optedOut, { set: { 'privacy.showInTrends': false } });
    const oxy: EligibilityReader = {
      // Oxy answers a subset and no reason: the minor is simply not in it.
      accountsEligibleForTrends: async (ids) => new Set(ids.filter((id) => id !== minor)),
    };

    const people = await selectPeople(
      [candidate(shown, 30, 20), candidate(minor, 30, 20), candidate(optedOut, 30, 20)],
      oxy,
    );
    expect(people.map((p) => p.term)).toEqual([shown]);
    expect(await loadTrendOptOuts([shown, optedOut])).toEqual(new Set([optedOut]));
  });

  it('shows at most a few people, strongest burst first', async () => {
    const ids = ['a', 'b', 'c', 'd', 'e'].map((label) => scope.user(label));
    const people = await selectPeople(
      ids.map((id, i) => candidate(id, 30, 14 + i * 2)),
      everyone,
    );
    expect(people).toHaveLength(TREND_PEOPLE_MAX);
    expect(people.map((p) => p.term)).toEqual([ids[4], ids[3], ids[2]]);
  });

  it('shows nobody when Oxy cannot be asked: failing closed costs a trend, not a minor', async () => {
    const broken: EligibilityReader = {
      accountsEligibleForTrends: vi.fn(async () => {
        throw new Error('oxy down');
      }),
    };
    const items = await buildPeopleTrends(
      [candidate(scope.user('x'), 30, 20)],
      new Date(),
      broken,
      async () => new Map(),
    );
    expect(items).toEqual([]);
  });

  it('builds a person row keyed by the account id, with no name stored', async () => {
    const id = scope.user('row');
    const [item] = await buildPeopleTrends(
      [candidate(id, 30, 20)],
      new Date(),
      everyone,
      async () => new Map(),
    );
    expect(item).toMatchObject({
      type: 'person',
      name: id,
      displayName: '',
      actorIds: [id],
      category: 'other',
    });
  });
});

describe('PeopleServingGate', () => {
  it('rechecks while serving, trusts an answer for a minute, and forgets on request', async () => {
    let now = 1_000_000;
    let eligibleNow = true;
    const ask = vi.fn(async (ids: readonly string[]) => new Set(eligibleNow ? ids : []));
    const gate = new PeopleServingGate({ accountsEligibleForTrends: ask }, () => now);
    const id = scope.user('gate');

    expect(await gate.admit([id])).toEqual(new Set([id]));
    // The account turns private: still trusted for a minute, then refused.
    eligibleNow = false;
    now += 30_000;
    expect(await gate.admit([id])).toEqual(new Set([id]));
    now += 31_000;
    expect(await gate.admit([id])).toEqual(new Set());
    expect(ask).toHaveBeenCalledTimes(2);

    // Forgetting makes the next look a fresh one.
    eligibleNow = true;
    gate.forget(id);
    expect(await gate.admit([id])).toEqual(new Set([id]));
  });

  it('admits nobody when Oxy cannot be asked, and honours the person switch', async () => {
    const id = scope.user('gate2');
    const down = new PeopleServingGate({
      accountsEligibleForTrends: async () => {
        throw new Error('oxy down');
      },
    });
    expect(await down.admit([id])).toEqual(new Set());

    await updateUserSettings(id, { set: { 'privacy.showInTrends': false } });
    const gate = new PeopleServingGate(everyone);
    expect(await gate.admit([id])).toEqual(new Set());
  });
});

describe('removePersonFromTrends', () => {
  it('deletes the person row and nothing that is only a term', async () => {
    const id = scope.user('leaving');
    const at = new Date();
    const row = {
      score: 1,
      rank: 1,
      volume: 9,
      calculatedAt: at,
      displayName: '',
      category: 'other' as const,
    };
    await getDb()
      .insert(trending)
      .values([
        { ...row, type: 'person', name: id },
        // A term that happens to carry the same text is not a person.
        { ...row, type: 'entity', name: id },
      ]);

    await removePersonFromTrends(id);

    const left = await getDb()
      .select({ type: trending.type })
      .from(trending)
      .where(sql`${trending.name} = ${id}`);
    expect(left).toEqual([{ type: 'entity' }]);
  });
});
