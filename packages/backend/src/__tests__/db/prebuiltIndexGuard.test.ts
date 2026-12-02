/**
 * The prebuilt-index guard (`src/db/prebuiltIndexGuard.ts`): the static check
 * `db:check-locks` runs over the migrations, and the guard's SQL on Postgres.
 */
import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { sql } from 'drizzle-orm';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { closePostgres, connectPostgres, type Database } from '../../db/postgres';
import {
  migrationIndexGuardProblems,
  PREBUILT_GUARD_BASELINE,
  PREBUILT_GUARD_MIN_ROWS,
  prebuiltIndexGuardSql,
} from '../../db/prebuiltIndexGuard';

const AFTER = String(PREBUILT_GUARD_BASELINE + 1).padStart(4, '0');
const unguarded = `-- oxy:deploy-phase=pre
CREATE INDEX IF NOT EXISTS "posts_example_idx" ON "posts" USING btree ("id");`;

describe('the static check', () => {
  it('refuses an index built inside the migration on an existing table', () => {
    const problems = migrationIndexGuardProblems(`${AFTER}_example`, unguarded);
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain('"posts_example_idx" is built on existing table "posts"');
    expect(problems[0]).toContain(prebuiltIndexGuardSql('posts_example_idx', 'posts'));
  });

  it('passes the same migration once the guard precedes the build', () => {
    const guarded = `${prebuiltIndexGuardSql('posts_example_idx', 'posts')}--> statement-breakpoint\n${unguarded}`;
    expect(migrationIndexGuardProblems(`${AFTER}_example`, guarded)).toEqual([]);
  });

  it('does not take a guard placed after the build, or one for another index', () => {
    expect(
      migrationIndexGuardProblems(
        `${AFTER}_example`,
        `${unguarded}\n${prebuiltIndexGuardSql('posts_example_idx', 'posts')}`,
      ),
    ).toHaveLength(1);
    expect(
      migrationIndexGuardProblems(
        `${AFTER}_example`,
        `${prebuiltIndexGuardSql('posts_other_idx', 'posts')}\n${unguarded}`,
      ),
    ).toHaveLength(1);
  });

  it('leaves CONCURRENTLY, an index on a table the file creates, and older migrations alone', () => {
    expect(
      migrationIndexGuardProblems(
        `${AFTER}_a`,
        'CREATE INDEX CONCURRENTLY IF NOT EXISTS "posts_example_idx" ON "posts" ("id");',
      ),
    ).toEqual([]);
    expect(
      migrationIndexGuardProblems(
        `${AFTER}_b`,
        'CREATE TABLE "fresh" ("id" text);--> statement-breakpoint\nCREATE INDEX "fresh_id_idx" ON "fresh" ("id");',
      ),
    ).toEqual([]);
    expect(migrationIndexGuardProblems('0154_erasure_indexes', unguarded)).toEqual([]);
  });

  it('holds for every migration in the repository', () => {
    const folder = path.resolve(import.meta.dir, '../../../drizzle');
    const problems = readdirSync(folder)
      .filter((name) => /^\d+_.+\.sql$/.test(name))
      .flatMap((name) =>
        migrationIndexGuardProblems(
          name.replace(/\.sql$/, ''),
          readFileSync(path.join(folder, name), 'utf8'),
        ),
      );
    expect(problems).toEqual([]);
  });
});

describe('the guard on Postgres', () => {
  let db: Database;
  const table = 'prebuilt_guard_probe';
  const index = 'prebuilt_guard_probe_id_idx';

  beforeAll(async () => {
    db = await connectPostgres();
    await db.execute(sql.raw(`DROP TABLE IF EXISTS ${table}`));
    await db.execute(sql.raw(`CREATE TABLE ${table} (id integer)`));
  });

  afterAll(async () => {
    await db.execute(sql.raw(`DROP TABLE IF EXISTS ${table}`));
    await closePostgres();
  });

  const guard = async (): Promise<void> => {
    await db.execute(sql.raw(prebuiltIndexGuardSql(index, table)));
  };

  it('lets a small table build in place', async () => {
    await db.execute(sql.raw(`INSERT INTO ${table} SELECT generate_series(1, 1000)`));
    await db.execute(sql.raw(`ANALYZE ${table}`));
    await expect(guard()).resolves.toBeUndefined();
  });

  it('stops before any lock on a large table whose index was not built first', async () => {
    await db.execute(
      sql.raw(`INSERT INTO ${table} SELECT generate_series(1, ${PREBUILT_GUARD_MIN_ROWS + 1000})`),
    );
    await db.execute(sql.raw(`ANALYZE ${table}`));
    await expect(guard()).rejects.toThrow(/must be built CONCURRENTLY out of band/);
  });

  it('passes over an index that was built out of band', async () => {
    await db.execute(sql.raw(`CREATE INDEX CONCURRENTLY ${index} ON ${table} (id)`));
    await expect(guard()).resolves.toBeUndefined();
  });
});
