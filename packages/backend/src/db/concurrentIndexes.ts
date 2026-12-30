/**
 * INDEXES THE MIGRATOR BUILDS `CONCURRENTLY`, AFTER THE MIGRATIONS.
 *
 * Why this exists: an index on a large existing table cannot be built inside a
 * migration. `@oxy.so/db/migrate` applies every migration in its own transaction,
 * where `CREATE INDEX CONCURRENTLY` is impossible, and a plain `CREATE INDEX`
 * holds SHARE on the table (every write waits) while it reads the whole heap:
 * ~24 s on `posts` on 2026-11-30. The prebuilt-index guard (`prebuiltIndexGuard.ts`)
 * therefore stops a migration that builds one in place, and the convention is to
 * build it by hand first. That convention cannot serve an index on a column the
 * SAME release adds: there is nothing to index until the release's own migration
 * has run.
 *
 * So an index of that kind is declared HERE instead of in a migration, and
 * `db/migrate.ts` builds it right after `runMigrations` returns, on the deploy's
 * own migration task — before `update-service`, so before any task of the new
 * image can query it (`.github/scripts/deploy-ecs-image.sh`). It is the same
 * shape and the same place as `extensions.ts`: a precondition the migrator
 * ensures, not a migration. The guard is untouched: migrations still may not
 * build an index on an existing table in place.
 *
 * `CREATE INDEX CONCURRENTLY` takes SHARE UPDATE EXCLUSIVE, which no read or
 * write conflicts with (only DDL, VACUUM and ANALYZE do), so posts keep being
 * written while it builds. It waits for transactions older than it to finish;
 * `lock_timeout` bounds each wait. A failed build leaves an INVALID index, which
 * `IF NOT EXISTS` would skip forever, so a build is checked for `indisvalid`, and
 * an invalid one is dropped (`DROP INDEX CONCURRENTLY`) and built again. If it
 * still fails, the migration task exits non-zero and the deploy stops before
 * routing anything: the previous image never reads the new column, so it keeps
 * serving, and the next deploy builds the index again.
 *
 * The drizzle schema declares each index too (`db/schema`), so drizzle-kit's
 * snapshot knows it and never emits it into a migration, and `hotPathIndexes`
 * classifies it like any other. A fresh database (dev, CI, tests) gets it from
 * the same step, since `testDatabase.ts` runs `migrate.ts`.
 */

import type postgres from 'postgres' with { 'resolution-mode': 'import' };
import { createDatabase } from '@oxy.so/db';
import { resolveDatabaseUrl } from './databaseUrl';

export interface ConcurrentIndex {
  /** The index name, as `pg_indexes` lists it. */
  readonly name: string;
  /** The table it is on. */
  readonly table: string;
  /** The column it indexes: the step skips the entry while the column does not exist. */
  readonly column: string;
  /** The definition after `CREATE INDEX CONCURRENTLY IF NOT EXISTS "<name>" ON "<table>"`. */
  readonly using: string;
  /** What reads it, and what pays without it. */
  readonly reason: string;
}

export const CONCURRENT_INDEXES: readonly ConcurrentIndex[] = [
  {
    name: 'posts_audience_languages_gin',
    table: 'posts',
    column: 'audience_languages',
    using: 'USING gin ("audience_languages") WHERE "posts"."audience_languages" is not null',
    reason:
      "The third arm of the reader-language disjunction (`readableInLanguagesSql`): a targeted post's " +
      'audience. Postgres serves a disjunction with a BitmapOr only when every arm has an index, so ' +
      'without it the discovery lanes lose the plan the classification and translation GIN indexes give ' +
      'them. Partial: it holds targeted posts only. Its column is added by 0239 in the same release.',
  },
];

/** The statement that builds `index`. */
export function concurrentIndexSql(index: ConcurrentIndex): string {
  return `CREATE INDEX CONCURRENTLY IF NOT EXISTS "${index.name}" ON "${index.table}" ${index.using}`;
}

/** Ample for a heap read of `posts`; the statement is bounded, never open-ended. */
const BUILD_STATEMENT_TIMEOUT_MS = 30 * 60 * 1000;
/** Each wait for an older transaction or the table lock. */
const BUILD_LOCK_TIMEOUT = '60s';
/** Builds per index before the migration task fails. */
const BUILD_ATTEMPTS = 3;

type IndexState = 'missing' | 'valid' | 'invalid' | 'no-column';

export interface ConcurrentIndexLogger {
  info(message: string): void;
}

/**
 * Build every {@link CONCURRENT_INDEXES} entry that is missing or invalid, one at
 * a time, outside any transaction. A dry run only reports what it would build.
 *
 * @throws {Error} When an index is still not valid after {@link BUILD_ATTEMPTS} builds.
 */
export async function ensureConcurrentIndexes(options: {
  databaseUrl: string;
  dryRun: boolean;
  logger: ConcurrentIndexLogger;
  indexes?: readonly ConcurrentIndex[];
}): Promise<void> {
  const indexes = options.indexes ?? CONCURRENT_INDEXES;
  if (indexes.length === 0) return;
  const database = resolveDatabaseUrl(options.databaseUrl);
  const { client } = createDatabase({
    databaseUrl: database.url,
    schema: {},
    statementTimeoutMs: BUILD_STATEMENT_TIMEOUT_MS,
    client: { ...database.options, max: 1 },
  });
  try {
    await client.unsafe(`SET lock_timeout = '${BUILD_LOCK_TIMEOUT}'`);
    for (const index of indexes) {
      const state = await indexState(client, index);
      if (state === 'valid' || state === 'no-column') continue;
      if (options.dryRun) {
        options.logger.info(`Would build ${index.name} CONCURRENTLY (${state}).`);
        continue;
      }
      await buildIndex(client, index, state, options.logger);
    }
  } finally {
    await client.end({ timeout: 5 });
  }
}

type Client = postgres.Sql;

async function indexState(client: Client, index: ConcurrentIndex): Promise<IndexState> {
  const [column] = await client`
    select 1 from information_schema.columns
    where table_schema = current_schema() and table_name = ${index.table}
      and column_name = ${index.column}`;
  if (!column) return 'no-column';
  const [row] = await client<{ valid: boolean }[]>`
    select i.indisvalid as valid
    from pg_index i
    join pg_class c on c.oid = i.indexrelid
    join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = current_schema() and c.relname = ${index.name}`;
  if (!row) return 'missing';
  return row.valid ? 'valid' : 'invalid';
}

async function buildIndex(
  client: Client,
  index: ConcurrentIndex,
  initial: IndexState,
  logger: ConcurrentIndexLogger,
): Promise<void> {
  let state = initial;
  let lastError: unknown;
  for (let attempt = 1; attempt <= BUILD_ATTEMPTS; attempt += 1) {
    if (state === 'invalid') {
      logger.info(`Dropping the invalid ${index.name} before building it again.`);
      await client.unsafe(`DROP INDEX CONCURRENTLY IF EXISTS "${index.name}"`);
    }
    const started = Date.now();
    logger.info(`Building ${index.name} CONCURRENTLY (attempt ${attempt}/${BUILD_ATTEMPTS}).`);
    try {
      await client.unsafe(concurrentIndexSql(index));
      lastError = undefined;
    } catch (error) {
      lastError = error;
    }
    state = await indexState(client, index);
    if (state === 'valid') {
      logger.info(`Built ${index.name} in ${Math.round((Date.now() - started) / 1000)} s.`);
      return;
    }
  }
  const reason = lastError instanceof Error ? `: ${lastError.message}` : '';
  throw new Error(
    `${index.name} is not valid after ${BUILD_ATTEMPTS} CONCURRENTLY builds${reason}. ` +
      'Nothing was routed to the new image; deploy again once whatever held the table is done.',
  );
}
