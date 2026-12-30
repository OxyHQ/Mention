/**
 * The migrator's concurrent index step (`db/concurrentIndexes.ts`) against a real
 * Postgres: it builds a missing index outside any transaction, rebuilds an invalid
 * one (what a failed `CREATE INDEX CONCURRENTLY` leaves), skips an index whose
 * column a migration has not created yet, and builds nothing on a dry run. On a
 * scratch table of its own, so the shared schema's indexes are never touched.
 */

import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { closePostgres, connectPostgres, getPostgresClient } from '../../db/postgres';
import {
  CONCURRENT_INDEXES,
  type ConcurrentIndex,
  concurrentIndexSql,
  ensureConcurrentIndexes,
} from '../../db/concurrentIndexes';

const table = `concurrent_probe_${randomUUID().replace(/-/g, '').slice(0, 12)}`;
const index: ConcurrentIndex = {
  name: `${table}_tags_gin`,
  table,
  column: 'tags',
  using: `USING gin ("tags") WHERE "${table}"."tags" is not null`,
  reason: 'test',
};
const messages: string[] = [];
const logger = { info: (message: string) => messages.push(message) };

async function state(): Promise<boolean | undefined> {
  const rows = await getPostgresClient()<{ valid: boolean }[]>`
    select i.indisvalid as valid from pg_index i join pg_class c on c.oid = i.indexrelid
    where c.relname = ${index.name}`;
  return rows[0]?.valid;
}

const run = (dryRun = false, indexes: readonly ConcurrentIndex[] = [index]) =>
  ensureConcurrentIndexes({ databaseUrl: process.env.DATABASE_URL ?? '', dryRun, logger, indexes });

beforeAll(async () => {
  await connectPostgres();
  await getPostgresClient().unsafe(`create table "${table}" (id text primary key, tags text[])`);
});

afterAll(async () => {
  await getPostgresClient().unsafe(`drop table if exists "${table}"`);
  await closePostgres();
});

describe('ensureConcurrentIndexes', () => {
  it('declares the audience index as a CONCURRENTLY build of its partial GIN', () => {
    expect(CONCURRENT_INDEXES.map(concurrentIndexSql)).toContain(
      'CREATE INDEX CONCURRENTLY IF NOT EXISTS "posts_audience_languages_gin" ON "posts" ' +
        'USING gin ("audience_languages") WHERE "posts"."audience_languages" is not null',
    );
  });

  it('builds nothing on a dry run, then builds the missing index', async () => {
    await run(true);
    expect(await state()).toBeUndefined();
    await run();
    expect(await state()).toBe(true);
  });

  it('drops and rebuilds an invalid index, and leaves a valid one alone', async () => {
    // What a CREATE INDEX CONCURRENTLY that failed part-way leaves behind.
    await getPostgresClient().unsafe(
      `update pg_index set indisvalid = false where indexrelid = '"${index.name}"'::regclass`,
    );
    messages.length = 0;
    await run();
    expect(await state()).toBe(true);
    expect(messages.some((message) => message.startsWith('Dropping the invalid'))).toBe(true);

    messages.length = 0;
    await run();
    expect(messages).toEqual([]);
  });

  it('skips an index whose column does not exist yet', async () => {
    messages.length = 0;
    await run(false, [{ ...index, name: `${table}_missing_idx`, column: 'not_there' }]);
    expect(messages).toEqual([]);
  });
});
