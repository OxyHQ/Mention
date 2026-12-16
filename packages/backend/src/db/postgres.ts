/**
 * PostgreSQL Connection
 *
 * Drizzle ORM over postgres.js (`drizzle-orm/postgres-js`). Runtime-agnostic:
 * the same code path serves the ECS image (which runs `bun server.ts`), a
 * developer's `bun --watch`, and the vitest suite (which runs under **node**,
 * see `packages/backend/package.json` `test`). That last one is the reason this
 * is postgres.js and NOT `drizzle-orm/bun-sql`: `bun-sql` reaches for the `Bun`
 * global and hard-fails the moment anything loads it outside Bun, which is
 * exactly what every test run does.
 *
 * Placement note: everything Postgres is kept together under `src/db/` rather
 * than split across two directories (oxy-api puts its connector
 * in `src/config/postgres.ts`).
 *
 * Connect once at boot, then read the handle synchronously from anywhere via
 * `getDb()`.
 */

import type { PostgresJsDatabase } from 'drizzle-orm/postgres-js';
import type postgres from 'postgres' with { 'resolution-mode': 'import' };
import { createDatabase } from '@oxy.so/db';
import { config } from '../config';
import { logger } from '../utils/logger';
import { resolveDatabaseUrl } from './databaseUrl';
import { instrumentPostgresClient } from './queryMetrics';
import * as schema from './schema';

/** Seconds `closePostgres` waits for in-flight queries before forcing the socket shut. */
const CLOSE_TIMEOUT_SECONDS = 5;

export type Database = PostgresJsDatabase<typeof schema>;

/**
 * An open transaction on that pool — the handle `db.transaction(async (tx) => …)`
 * passes its callback.
 *
 * DERIVED from `Database` rather than written out, so it cannot drift from the
 * schema or from drizzle's generics when either changes.
 */
export type Transaction = Parameters<Parameters<Database['transaction']>[0]>[0];

/**
 * Either handle. A write that must be able to JOIN a caller's transaction takes
 * this: a `Transaction` is not assignable to `Database` (it has no `$client`),
 * so a helper typed only as `Database` silently forces its caller to run OUTSIDE
 * the transaction — which is how a guarded write loses its atomicity with the
 * work it is supposed to be atomic WITH. Mention has two real transactional
 * paths that depend on this (`PostEngagementCommandService`,
 * `ReportIntakeService.createReport`).
 */
export type DatabaseOrTransaction = Database | Transaction;

let db: Database | null = null;
let client: postgres.Sql | null = null;

/**
 * Open the connection pool. Call once during startup, before serving traffic.
 *
 * Idempotent: a second call returns the existing handle rather than opening a
 * second pool.
 *
 * @throws {Error} When `DATABASE_URL` is unset — a startup misconfiguration;
 *   fail fast and loudly rather than degrade. Callers that must tolerate an
 *   unmigrated deployment check `config.postgres.url` first.
 */
export async function connectPostgres(): Promise<Database> {
  return openPool({ statementTimeoutMs: config.postgres.scriptStatementTimeoutMs });
}

/**
 * Open the SERVING process's pool: {@link connectPostgres} with
 * `config.postgres.statementTimeoutMs` on every connection, so no request can
 * hold a pooled connection behind a runaway statement. A leader job that
 * legitimately runs longer raises it for its own transaction with
 * `withStatementTimeout`. One-shot scripts and the deploy gate use
 * {@link connectPostgres}: they run alone, under an operator, bounded by their
 * task and by `PG_SCRIPT_STATEMENT_TIMEOUT_MS` (default 5 minutes), which a
 * longer one-shot raises on its own task.
 *
 * A separate entry point rather than an options argument: the test suites hand
 * `connectPostgres` straight to `beforeAll`, and vitest reads a hook's first
 * parameter as a fixture.
 */
export async function connectServingPostgres(): Promise<Database> {
  return openPool({ statementTimeoutMs: config.postgres.statementTimeoutMs });
}

async function openPool(options: { statementTimeoutMs: number }): Promise<Database> {
  if (db) return db;

  const url = config.postgres.url;
  if (!url) {
    throw new Error(
      'DATABASE_URL is not set. Start a local Postgres with: ' +
        'docker compose -f docker-compose.postgres.yml up -d postgres',
    );
  }

  const maxPoolSize = config.postgres.maxPoolSize;
  // `createDatabase` is what guarantees this handle is built with
  // `DATABASE_CASING`: drizzle applies `casing` at RUNTIME when building SQL,
  // drizzle-kit applies it at GENERATE time when emitting DDL, and they must
  // agree or queries reference columns the migrations never created — see
  // `@oxy.so/db`'s `casing.ts`.
  // Read by `databaseUrl.ts`, not by the driver: postgres.js 4 reads some url
  // parameters differently from 3.x, so the identity and TLS go in as explicit
  // options, which the driver prefers over any url.
  const database = resolveDatabaseUrl(url);
  const created = createDatabase({
    databaseUrl: database.url,
    schema,
    // A startup parameter, so it holds from the connection's first statement;
    // `@oxy.so/db` derives the client-side query deadline from it, which
    // destroys a connection the server has gone silent on.
    statementTimeoutMs: options.statementTimeoutMs,
    client: {
      ...database.options,
      max: maxPoolSize,
      idle_timeout: config.postgres.idleTimeoutSeconds,
      connect_timeout: config.postgres.connectTimeoutSeconds,
      max_lifetime: config.postgres.maxLifetimeSeconds,
      onnotice: (notice) => logger.debug('Postgres notice', { notice: notice.message }),
    },
  });

  // Patch the client BEFORE the boot probe, and before anything can query
  // through the drizzle handle. `createDatabase` already handed that handle the
  // client by reference, so this mutates the very object drizzle will use —
  // see `queryMetrics.ts` for why a wrapper returned here would measure nothing.
  instrumentPostgresClient(created.client);

  // postgres.js connects lazily, so constructing the pool proves nothing. Issue
  // a real round trip here so an unreachable/misconfigured database fails during
  // startup instead of on the first user request — and only publish the handle
  // once that round trip succeeded.
  try {
    await created.client`select 1`;
  } catch (error) {
    await created.client.end({ timeout: CLOSE_TIMEOUT_SECONDS });
    throw error;
  }

  client = created.client;
  db = created.db;

  logger.info('Connected to PostgreSQL successfully', {
    maxPoolSize,
    statementTimeoutMs: options.statementTimeoutMs,
  });
  return db;
}

/**
 * The connection opened by `connectPostgres()`.
 *
 * @throws {Error} If called before `connectPostgres()` resolved — a programming
 *   error (a query issued before startup finished), not a runtime condition to
 *   recover from.
 */
export function getDb(): Database {
  if (!db) {
    throw new Error(
      'PostgreSQL is not connected. Call connectPostgres() during startup ' +
        'before issuing queries.',
    );
  }
  return db;
}

/**
 * The raw `postgres.js` handle underneath the drizzle instance.
 *
 * Narrow on purpose, and it has exactly ONE legitimate caller — a boot-time
 * check, never request-path code: the migration LEDGER, which lives in the
 * `drizzle` schema and is deliberately absent from `db/schema`. Drizzle owns
 * those rows, so modelling them here would invite application code to write to a
 * table the migrator treats as its own; reading them needs raw SQL.
 *
 * A second caller used to sit here — the retired backfill's bulk loader, which
 * needed `COPY` and `ANALYZE`, neither of which drizzle wraps. That remains the
 * only other shape that would justify reaching for this handle.
 *
 * Everything serving a request goes through {@link getDb}. A caller reaching
 * for this to run ordinary SQL is bypassing the schema types and the casing
 * configuration that keep queries and migrations agreeing on column names.
 *
 * @throws {Error} If called before `connectPostgres()` resolved — the same
 *   programming error {@link getDb} reports, for the same reason.
 */
export function getPostgresClient(): postgres.Sql {
  if (!client) {
    throw new Error(
      'PostgreSQL is not connected. Call connectPostgres() during startup ' +
        'before reaching for the raw client.',
    );
  }
  return client;
}

/**
 * Whether `connectPostgres()` has published a handle.
 *
 * SYNCHRONOUS and cheap, so a hot synchronous caller can ask "is there a pool at
 * all?" without a round trip. It is deliberately NOT a liveness check: a pool
 * can exist while the server is unreachable. Anything that must know the
 * database ANSWERS — the health endpoint, a startup gate — uses
 * {@link checkPostgresHealth}, which issues a real query.
 */
export function isPostgresConnected(): boolean {
  return db !== null;
}

/**
 * Whether the database answers a trivial query right now.
 *
 * Never throws: an unreachable database is a health-check RESULT, not an error
 * for the caller to handle.
 */
export async function checkPostgresHealth(): Promise<boolean> {
  const instanceClient = client;
  if (!instanceClient) return false;
  try {
    await instanceClient`select 1`;
    return true;
  } catch (error) {
    logger.error('Postgres health check failed', error);
    return false;
  }
}

/** Close the pool (for shutdown hooks). Safe to call when never connected. */
export async function closePostgres(): Promise<void> {
  const instanceClient = client;
  if (!instanceClient) return;
  client = null;
  db = null;
  await instanceClient.end({ timeout: CLOSE_TIMEOUT_SECONDS });
}
