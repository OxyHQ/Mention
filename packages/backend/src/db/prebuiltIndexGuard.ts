/**
 * AN INDEX ON A LARGE TABLE IS BUILT CONCURRENTLY OUT OF BAND, OR THE DEPLOY STOPS.
 *
 * drizzle runs every migration inside a transaction, where `CREATE INDEX
 * CONCURRENTLY` is impossible, so a migration's `CREATE INDEX` takes a SHARE lock
 * and blocks every write to its table while it reads the whole heap. The
 * convention (`oxy-db-check-migration-locks`, rule 3) is to build the index
 * `CONCURRENTLY` on production first and make the migration `IF NOT EXISTS`, a
 * no-op over it. Nothing enforced the "first": on 2026-11-30 a migration that
 * was merged before its out-of-band build ran a plain `CREATE INDEX` on `posts`
 * (14M rows) for ~24 s in the deploy's pre-phase, blocking post writes.
 *
 * So every migration after {@link PREBUILT_GUARD_BASELINE} that builds an index on
 * a table it did not create must carry, BEFORE the `CREATE INDEX`, the guard
 * {@link prebuiltIndexGuardSql} renders: when the index does not exist yet and
 * the table holds more than {@link PREBUILT_GUARD_MIN_ROWS} rows, it raises, the
 * migration's transaction rolls back before any lock is taken, and the deploy
 * stops with an instruction. On a fresh or small database (dev, CI, tests) the
 * guard passes and the index is built in place. `migrationIndexGuardProblems`
 * is the static half, run by `db:check-locks`.
 */

/** Migrations up to and including this one predate the guard (0154 was built in place). */
export const PREBUILT_GUARD_BASELINE = 154;

/** Below this many rows (planner estimate) an in-place build takes well under a second. */
export const PREBUILT_GUARD_MIN_ROWS = 100_000;

const IDENT = `"?([a-z0-9_]+)"?`;
const CREATE_TABLE = new RegExp(`create table (?:if not exists )?${IDENT}`, 'g');
const CREATE_INDEX = new RegExp(
  `create (?:unique )?index (concurrently )?(?:if not exists )?${IDENT} on (?:only )?${IDENT}`,
  'g',
);

/** The guard a migration puts before `CREATE INDEX "<index>" ON "<table>"`. */
export function prebuiltIndexGuardSql(index: string, table: string): string {
  return [
    'DO $$',
    'BEGIN',
    `  IF to_regclass('${index}') IS NULL`,
    `     AND (SELECT reltuples FROM pg_class WHERE oid = to_regclass('${table}')) > ${PREBUILT_GUARD_MIN_ROWS} THEN`,
    `    RAISE EXCEPTION '${index} must be built CONCURRENTLY out of band before this migration runs: ${table} is too large to index inside a transaction. See packages/backend/src/db/prebuiltIndexGuard.ts.';`,
    '  END IF;',
    'END $$;',
  ].join('\n');
}

function normalised(sql: string): string {
  return sql
    .replace(/--[^\n]*/g, ' ')
    .replace(/\s+/g, ' ')
    .toLowerCase();
}

/** Whether `before` (the SQL ahead of the CREATE INDEX) holds the guard for `index` on `table`. */
function hasGuard(before: string, index: string, table: string): boolean {
  // The load-bearing parts, so formatting and the message may differ.
  return (
    before.includes(`to_regclass('${index}') is null`) &&
    before.includes(`oid = to_regclass('${table}')) > ${PREBUILT_GUARD_MIN_ROWS}`) &&
    before.includes('raise exception')
  );
}

/** Problems in one migration file (`tag` is its file name without `.sql`). */
export function migrationIndexGuardProblems(tag: string, contents: string): string[] {
  const number = Number.parseInt(tag, 10);
  if (!Number.isSafeInteger(number) || number <= PREBUILT_GUARD_BASELINE) return [];
  const sql = normalised(contents);
  const created = new Set([...sql.matchAll(CREATE_TABLE)].map((match) => match[1]));
  const problems: string[] = [];
  for (const match of sql.matchAll(CREATE_INDEX)) {
    const [, concurrently, index, table] = match;
    if (concurrently || created.has(table)) continue;
    if (!hasGuard(sql.slice(0, match.index), index, table)) {
      problems.push(
        `${tag}: "${index}" is built on existing table "${table}" inside the migration's ` +
          'transaction without the prebuilt-index guard. Build it CONCURRENTLY out of band ' +
          'first and put this before the CREATE INDEX:\n' +
          prebuiltIndexGuardSql(index, table),
      );
    }
  }
  return problems;
}
