/**
 * `db:check-locks`, second half: every index a migration builds on an existing
 * table carries the prebuilt-index guard (`src/db/prebuiltIndexGuard.ts`).
 * Usage: bun scripts/check-prebuilt-indexes.ts [migrations folder]
 */
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { migrationIndexGuardProblems } from '../src/db/prebuiltIndexGuard';

const folder = path.resolve(process.argv[2] ?? 'drizzle');
const files = readdirSync(folder)
  .filter((name) => /^\d+_.+\.sql$/.test(name))
  .sort();
const problems = files.flatMap((name) =>
  migrationIndexGuardProblems(
    name.replace(/\.sql$/, ''),
    readFileSync(path.join(folder, name), 'utf8'),
  ),
);

if (problems.length > 0) {
  for (const problem of problems) console.error(problem);
  process.exit(1);
}
console.log(`Prebuilt-index guard check passed (${files.length} migration(s) read).`);
