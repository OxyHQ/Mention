/**
 * `0225_purge_health_user_topic_signals` and `0226_purge_health_interest_tags`
 * delete what was stored against a person before health was excluded.
 *
 * The test database was migrated with empty tables, so asserting the end state
 * would prove nothing about the statements. This file seeds LEGACY rows, runs
 * every statement of the two real files over them inside a transaction that is
 * always rolled back, and reads what survived. Nothing it writes outlives the
 * test, and the purge cannot reach another suite's rows.
 *
 * Besides the rows that must go, it seeds the ones that must stay: other topics,
 * look-alike names, a list followed through the same table as a hashtag, and the
 * order of what remains.
 */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { eq, sql } from 'drizzle-orm';

import { closePostgres, connectPostgres, type Database } from '../../db/postgres';
import { MIGRATIONS_FOLDER } from '../../db/migrationsFolder';
import { entityFollows } from '../../db/schema/engagement';
import { userBehaviorTopics, userBehaviors, userSettings } from '../../db/schema/userProfile';
import { excludedUserTopicNames } from '../../services/topics/excludedUserTopics';

const TOPICS_TAG = '0225_purge_health_user_topic_signals';
const INTERESTS_TAG = '0226_purge_health_interest_tags';

function file(tag: string): string {
  return readFileSync(join(MIGRATIONS_FOLDER, `${tag}.sql`), 'utf8');
}

function statements(tag: string): string[] {
  return file(tag)
    .split('--> statement-breakpoint')
    .map((statement) => statement.trim())
    .filter(Boolean);
}

/** Thrown to roll the transaction back after the assertions have been read. */
class Rollback extends Error {}

let db: Database;

beforeAll(async () => {
  db = await connectPostgres();
});

afterAll(async () => {
  await closePostgres();
});

/** Run `body` in a transaction that never commits, returning what it returned. */
async function inRolledBackTransaction<T>(
  body: (tx: Parameters<Parameters<Database['transaction']>[0]>[0]) => Promise<T>,
): Promise<T> {
  let result: T | undefined;
  try {
    await db.transaction(async (tx) => {
      result = await body(tx);
      throw new Rollback();
    });
  } catch (error) {
    if (!(error instanceof Rollback)) throw error;
  }
  return result as T;
}

describe('the purge names exactly the excluded topics', () => {
  it('carries the list excludedUserTopicNames() resolves to, in both files', () => {
    for (const tag of [TOPICS_TAG, INTERESTS_TAG]) {
      const lists = [...file(tag).matchAll(/ARRAY\[('[^\]]*')\]/g)].map((match) =>
        match[1].split(', ').map((name) => name.replaceAll("'", '')),
      );
      expect(lists.length).toBeGreaterThan(0);
      for (const list of lists) expect(list).toEqual(excludedUserTopicNames());
    }
  });

  it('declares itself a data purge that is safe to run before the rollout', () => {
    for (const tag of [TOPICS_TAG, INTERESTS_TAG]) {
      expect(file(tag)).toMatch(/^-- oxy:deploy-phase=pre$/m);
    }
  });

  it('keeps the hot user_settings statement alone in its file', () => {
    expect(statements(INTERESTS_TAG)).toHaveLength(1);
    const code = file(TOPICS_TAG)
      .split('\n')
      .filter((line) => !line.startsWith('--'))
      .join('\n');
    expect(code).not.toContain('user_settings');
  });
});

describe('0225 — per-topic weights, hidden topics and followed hashtags', () => {
  it('removes every excluded entry of every account and nothing else', async () => {
    const run = randomUUID();
    const viewers = [`purge-a-${run}`, `purge-b-${run}`, `purge-c-${run}`];
    const [a, b, c] = viewers;

    const result = await inRolledBackTransaction(async (tx) => {
      const behaviorIds: Record<string, string> = {};
      for (const viewer of viewers) {
        const [row] = await tx
          .insert(userBehaviors)
          .values({ oxyUserId: viewer })
          .returning({ id: userBehaviors.id });
        behaviorIds[viewer] = row.id;
      }
      const topic = (viewer: string, name: string) =>
        tx.insert(userBehaviorTopics).values({
          behaviorId: behaviorIds[viewer],
          topic: name,
          weight: 0.5,
          interactionCount: 10,
        });
      for (const name of [
        'health',
        'Health',
        '#health',
        'wellness',
        'fitness',
        'mental_health',
        'mental-health',
        'Mental Health',
        'mentalhealth',
        'yoga',
        'nutrition',
        'meditation',
        'workout',
        // Stay: other topics, and names that merely contain one.
        'music',
        'healthcare-policy',
        'healthy-eating',
        'public-health-policy',
        'yoga-pants-review',
      ]) {
        await topic(a, name);
      }
      await topic(b, 'health');
      await topic(c, 'science');

      const hide = (viewer: string, hiddenTopics: string[]) =>
        tx
          .update(userBehaviors)
          .set({ hiddenTopics })
          .where(eq(userBehaviors.id, behaviorIds[viewer]));
      await hide(a, ['Politics', 'health', 'sports', '#Wellness', 'fitness', 'tech']);
      await hide(b, ['yoga']);
      await hide(c, ['news']);

      const follow = (viewer: string, entityType: 'hashtag' | 'list', entityId: string) =>
        tx.insert(entityFollows).values({ userId: viewer, entityType, entityId });
      await follow(a, 'hashtag', 'fitness');
      await follow(a, 'hashtag', 'mentalhealth');
      await follow(a, 'hashtag', 'design');
      await follow(b, 'hashtag', 'health');
      // A list whose id happens to read like an excluded name is not a hashtag.
      await follow(a, 'list', 'health');

      for (const statement of statements(TOPICS_TAG)) await tx.execute(sql.raw(statement));

      const topics = await tx.execute<{ oxy_user_id: string; topic: string }>(
        sql`select b.oxy_user_id, t.topic from user_behavior_topics t
          join user_behaviors b on b.id = t.behavior_id
          where b.oxy_user_id in (${a}, ${b}, ${c}) order by 1, 2`,
      );
      const hidden = await tx.execute<{ oxy_user_id: string; hidden_topics: string[] }>(
        sql`select oxy_user_id, hidden_topics from user_behaviors
          where oxy_user_id in (${a}, ${b}, ${c}) order by 1`,
      );
      const follows = await tx.execute<{ user_id: string; entity_type: string; entity_id: string }>(
        sql`select user_id, entity_type, entity_id from entity_follows
          where user_id in (${a}, ${b}, ${c}) order by 1, 2, 3`,
      );
      return { topics: [...topics], hidden: [...hidden], follows: [...follows] };
    });

    expect(result.topics.filter((row) => row.oxy_user_id === a).map((row) => row.topic)).toEqual([
      'healthcare-policy',
      'healthy-eating',
      'music',
      'public-health-policy',
      'yoga-pants-review',
    ]);
    expect(result.topics.filter((row) => row.oxy_user_id === b)).toEqual([]);
    expect(result.topics.filter((row) => row.oxy_user_id === c).map((row) => row.topic)).toEqual([
      'science',
    ]);

    const hiddenOf = (viewer: string) =>
      result.hidden.find((row) => row.oxy_user_id === viewer)?.hidden_topics;
    // The others stay, in their order.
    expect(hiddenOf(a)).toEqual(['Politics', 'sports', 'tech']);
    expect(hiddenOf(b)).toEqual([]);
    expect(hiddenOf(c)).toEqual(['news']);

    expect(result.follows).toEqual([
      { user_id: a, entity_type: 'hashtag', entity_id: 'design' },
      { user_id: a, entity_type: 'list', entity_id: 'health' },
    ]);
  });

  it('is a no-op the second time, so a re-run after the rollout is safe', async () => {
    const viewer = `purge-twice-${randomUUID()}`;
    const rows = await inRolledBackTransaction(async (tx) => {
      const [row] = await tx
        .insert(userBehaviors)
        .values({ oxyUserId: viewer })
        .returning({ id: userBehaviors.id });
      await tx.insert(userBehaviorTopics).values(
        ['health', 'music'].map((topic) => ({
          behaviorId: row.id,
          topic,
          weight: 0.5,
          interactionCount: 1,
        })),
      );
      for (const statement of statements(TOPICS_TAG)) await tx.execute(sql.raw(statement));
      for (const statement of statements(TOPICS_TAG)) await tx.execute(sql.raw(statement));
      return [
        ...(await tx.execute<{ topic: string }>(
          sql`select topic from user_behavior_topics where behavior_id = ${row.id}`,
        )),
      ];
    });
    expect(rows).toEqual([{ topic: 'music' }]);
  });
});

describe('0226 — onboarding interests', () => {
  it('removes the excluded interests, keeps the rest in order, and leaves other rows unwritten', async () => {
    const run = randomUUID();
    const [a, b, c, d] = ['a', 'b', 'c', 'd'].map((label) => `purge-int-${label}-${run}`);

    const result = await inRolledBackTransaction(async (tx) => {
      const tags = (viewer: string, interestTags: string[] | null) =>
        tx.insert(userSettings).values({ oxyUserId: viewer, interestTags });
      await tags(a, ['music', 'Health', 'science', 'yoga', 'friends-and-family', '#Mental_Health']);
      await tags(b, ['wellness']);
      await tags(c, ['music', 'science']);
      await tags(d, null);
      const before = await tx.execute<{ oxy_user_id: string; updated_at: Date }>(
        sql`select oxy_user_id, updated_at from user_settings where oxy_user_id in (${c}, ${d})`,
      );

      for (const statement of statements(INTERESTS_TAG)) await tx.execute(sql.raw(statement));

      const after = await tx.execute<{
        oxy_user_id: string;
        interest_tags: string[] | null;
        updated_at: Date;
      }>(
        sql`select oxy_user_id, interest_tags, updated_at from user_settings
          where oxy_user_id in (${a}, ${b}, ${c}, ${d}) order by 1`,
      );
      return { before: [...before], after: [...after] };
    });

    const tagsOf = (viewer: string) =>
      result.after.find((row) => row.oxy_user_id === viewer)?.interest_tags;
    expect(tagsOf(a)).toEqual(['music', 'science', 'friends-and-family']);
    expect(tagsOf(b)).toEqual([]);
    expect(tagsOf(c)).toEqual(['music', 'science']);
    expect(tagsOf(d)).toBeNull();
    // Rows with nothing to purge are not rewritten.
    for (const row of result.before) {
      expect(result.after.find((r) => r.oxy_user_id === row.oxy_user_id)?.updated_at).toEqual(
        row.updated_at,
      );
    }
  });
});
