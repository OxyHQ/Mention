/**
 * Per-instance Ethos over real rows: which instances the daily measurement
 * weighs (enough posts AND enough jury-confirmed ones, in force), that an appeal
 * lifts the weight, that only the stranger's post is lowered, and that nothing is
 * weighed while Oxy's scoring is off.
 */

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { inArray } from 'drizzle-orm';
import { MtnConfig } from '@mention/shared-types';

const scoring = { on: true };
vi.mock('../../services/ethos/standing', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../services/ethos/standing')>()),
  ethosScoringEnabled: vi.fn(async () => scoring.on),
}));

import { closePostgres, connectPostgres, getDb } from '../../db/postgres';
import { recordQualitySignal, revokeQualitySignal } from '../../db/quality/qualitySignalRepository';
import { federatedActors } from '../../db/schema/federation';
import { federatedInstanceEthos } from '../../db/schema/instanceEthos';
import {
  authorInstanceWeight,
  instanceWeightFor,
  instanceWeights,
  measureInstances,
  resetInstanceWeights,
  storeInstanceMeasures,
} from '../../services/ethos/instanceEthos';
import { clearPostScope, postScope, seedPosts } from '../helpers/postFixtures';

// Each case seeds a few hundred posts through the real writer: more room than the default under a loaded run.
vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });

const scope = postScope('instance-ethos');
const cfg = MtnConfig.feed.qualitySignals.instanceEthos;
const actorIds: string[] = [];
const signalRefs: string[] = [];

async function seedInstance(
  domain: string,
  label: string,
  posts: number,
  ruled: number,
  reason = 'integrity.spam',
) {
  const oxyUserId = scope.user(label);
  const id = `${scope.name}-${label}`;
  actorIds.push(id);
  await getDb()
    .insert(federatedActors)
    .values({
      id,
      uri: `https://${domain}/users/${label}`,
      username: label,
      domain,
      acct: `${label}@${domain}`,
      oxyUserId,
    });
  const rows = await seedPosts(
    scope,
    Array.from({ length: posts }, () => ({ oxyUserId })),
  );
  for (const [index, post] of rows.slice(0, ruled).entries()) {
    const sourceRef = `${scope.name}-${label}-${index}`;
    signalRefs.push(sourceRef);
    await recordQualitySignal({
      source: 'jury',
      sourceRef,
      verdict: 'junk',
      reason,
      postId: post.id,
      subjectOxyUserId: oxyUserId,
    });
  }
  return rows;
}

const mine = (measures: Awaited<ReturnType<typeof measureInstances>>) =>
  measures.filter((m) => m.domain.endsWith('.instance-ethos.test'));

beforeAll(async () => {
  await connectPostgres();
});
beforeEach(() => {
  scoring.on = true;
  resetInstanceWeights();
});
afterEach(async () => {
  await clearPostScope(scope);
  if (actorIds.length > 0)
    await getDb()
      .delete(federatedActors)
      .where(inArray(federatedActors.id, actorIds.splice(0)));
  await getDb().delete(federatedInstanceEthos);
});
afterAll(async () => {
  await closePostgres();
});

describe('instanceWeightFor', () => {
  it('is 1 up to the start rate, falls linearly, and never below the floor', () => {
    expect(instanceWeightFor(0)).toBe(1);
    expect(instanceWeightFor(cfg.fromRate)).toBe(1);
    expect(instanceWeightFor((cfg.fromRate + cfg.atRate) / 2)).toBeCloseTo(
      (1 + cfg.floorWeight) / 2,
    );
    expect(instanceWeightFor(cfg.atRate)).toBeCloseTo(cfg.floorWeight);
    expect(instanceWeightFor(1)).toBeCloseTo(cfg.floorWeight);
    expect(cfg.floorWeight).toBeGreaterThan(0.5);
  });
});

describe('measureInstances', () => {
  it('weighs an instance with enough posts and enough confirmed spam, and only that one', async () => {
    await seedInstance('spammy.instance-ethos.test', 'a', 120, 12);
    await seedInstance('fine.instance-ethos.test', 'b', 120, cfg.minRuledPosts - 1);
    await seedInstance('tiny.instance-ethos.test', 'c', 10, 8);

    const measures = mine(await measureInstances());
    expect(measures).toHaveLength(1);
    expect(measures[0]).toMatchObject({
      domain: 'spammy.instance-ethos.test',
      samplePosts: 120,
      ruledPosts: 12,
    });
    expect(measures[0].weight).toBeCloseTo(instanceWeightFor(12 / 120));
    expect(measures[0].weight).toBeGreaterThanOrEqual(cfg.floorWeight);
    expect(measures[0].weight).toBeLessThan(1);
  });

  it('weighs an instance for spam alone, not for other junk findings', async () => {
    await seedInstance('scams.instance-ethos.test', 'a', 120, 12, 'integrity.scam');
    expect(mine(await measureInstances())).toHaveLength(0);
  });

  it('lets an appeal lift the weight: a revoked ruling no longer counts', async () => {
    await seedInstance('appeal.instance-ethos.test', 'a', 120, 12);
    expect(mine(await measureInstances())).toHaveLength(1);
    for (const ref of signalRefs.splice(0, 8)) {
      await revokeQualitySignal({ source: 'jury', sourceRef: ref });
    }
    expect(mine(await measureInstances())).toHaveLength(0);
  });

  it('counts only federated authors: native accounts have no instance', async () => {
    const rows = await seedPosts(
      scope,
      Array.from({ length: 120 }, () => ({ oxyUserId: scope.user('native') })),
    );
    for (const [index, post] of rows.slice(0, 12).entries()) {
      const sourceRef = `${scope.name}-native-${index}`;
      signalRefs.push(sourceRef);
      await recordQualitySignal({
        source: 'jury',
        sourceRef,
        verdict: 'junk',
        reason: 'integrity.spam',
        postId: post.id,
      });
    }
    expect(mine(await measureInstances())).toHaveLength(0);
  });
});

describe('what ranking reads', () => {
  const measure = {
    domain: 'spammy.instance-ethos.test',
    samplePosts: 120,
    ruledPosts: 12,
    weight: 0.8,
  };

  it('weighs a stranger of the instance, never an author the reader follows', async () => {
    await storeInstanceMeasures([measure]);
    const weights = await instanceWeights();
    expect(weights.get('spammy.instance-ethos.test')).toBe(0.8);
    const instanceOf = new Map([['remote', 'spammy.instance-ethos.test']]);
    expect(authorInstanceWeight('remote', instanceOf, weights, new Set())).toBe(0.8);
    expect(authorInstanceWeight('remote', instanceOf, weights, new Set(['remote']))).toBe(1);
    expect(authorInstanceWeight('native', instanceOf, weights, new Set())).toBe(1);
    expect(authorInstanceWeight(undefined, instanceOf, weights, new Set())).toBe(1);
  });

  it('weighs NOTHING while Oxy scoring is off, though the figures are stored', async () => {
    await storeInstanceMeasures([measure]);
    scoring.on = false;
    resetInstanceWeights();
    expect((await instanceWeights()).size).toBe(0);
  });

  it('replaces the stored weights each run, so an instance that recovered is released', async () => {
    await storeInstanceMeasures([measure]);
    await storeInstanceMeasures([]);
    resetInstanceWeights();
    expect((await instanceWeights()).size).toBe(0);
  });
});
