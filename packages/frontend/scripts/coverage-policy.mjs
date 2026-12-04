#!/usr/bin/env node

/**
 * The frontend coverage policy: a critical-path floor plus a no-regression
 * ratchet, evaluated against the report `test:coverage` just produced.
 *
 * WHY THIS EXISTS RATHER THAN A HIGHER `global` NUMBER IN package.json
 *
 * A global percentage is satisfied by whatever is cheapest to cover, which is
 * never the code that matters. Measured on `c96c2764`: the declared global floor
 * was 14.86% statements while the suite actually produced 28.34% — 13.5 points
 * of slack, enough to delete every test in `stores/` and `services/` and still
 * report green. A floor that far under the measurement is not a floor.
 *
 * So the policy names the code instead:
 *
 *   1. DOMAINS are globs over the behavioural-logic tree (stores, services, lib,
 *      db, providers, post-mutation hooks). Every file a domain glob matches
 *      must be classified — pinned, or written down as unenforceable with a
 *      reason. A file in neither FAILS. That is the half a hand-maintained list
 *      cannot do: a new service lands already inside the gate.
 *   2. PINS are the measured covered/total counts of every classified file. A
 *      pin holds its file to the RULE below, so it catches the one thing a
 *      global number hides — a single critical file losing its tests while the
 *      aggregate is propped up elsewhere — and never fires on deleted code.
 *   3. The CRITICAL-PATH BAR applies to the seven areas issue #700 names. A file
 *      there must clear the bar or appear in `belowBarExemptions` with a reason.
 *      The exemption list carries an EXACT count, so it cannot grow one
 *      defensible line at a time.
 *   4. The RATCHET holds the whole report to the RULE against the recorded
 *      baseline. Falling more than `uncoveredSlackAllowance` items inside it
 *      means the baseline is stale; the daily `coverage-reanchor` workflow
 *      re-anchors main then — without that, tests added today could be deleted
 *      next month unnoticed.
 *   5. The baseline file itself may not RELAX against the base revision. This is
 *      what stops the obvious escape: re-recording a looser baseline in the same
 *      pull request that removed the tests.
 *
 * THE RULE, PER METRIC, IN EXACT COUNTS
 *
 * From an anchor of C covered out of T items (U = T - C uncovered), with G items
 * ADDED since: the code may now have at most U + G * U / T uncovered items.
 * Added code may be uncovered at the anchor's own rate — new code must be
 * covered at least as well as the average, as before — and nothing that was
 * covered may become uncovered. Deleting code removes items without adding any,
 * so deleting tested code can never fail. It is compared as integers,
 * uncovered * T <= U * T + G * U, so nothing rounds.
 *
 * For a pin, G is that file's growth. For the whole report, G is the sum of
 * every file's growth, max(0, now - anchor), never the net change of the total:
 * a net total would let a deletion in one file cancel the allowance an addition
 * in another earned, so deleting tested code would fail beside any addition,
 * and two queued changes — one deleting, one adding at the average — would each
 * pass alone and fail together.
 *
 * WHY NOT PERCENTAGES
 *
 * A ratio below 100% falls whenever covered code is deleted, though nothing
 * became less tested: removing one tested function took functions from 50.88%
 * to 50.87% and failed a two-decimal ratchet with zero allowed drop. Rounding
 * also made two changes that each passed alone fail together in the merge
 * queue, at random, whenever their sum crossed a 0.01 step.
 *
 * Every check below is paired with the question "what would this report if the
 * thing it measures were absent?" — `scripts/test-coverage-policy.mjs` mutates
 * each one and requires it to go red.
 *
 * Usage:
 *   node scripts/coverage-policy.mjs [--coverage-dir <dir>] [--base <git-rev>]
 *   node scripts/coverage-policy.mjs --record [--refresh] [--coverage-dir <dir>]
 *
 * `--record` only adds pins for newly classified files and drops pins for files
 * that left the domains; every other recorded number stays byte-identical, so
 * two changes that each add a file do not conflict in the merge queue.
 * `--record --refresh` re-anchors everything at the current measurement.
 *
 * THE BASELINE'S LAYOUT
 *
 * `coverage-baseline/total.json` holds the format and the totals, which only a
 * refresh writes. `coverage-baseline/files/<source path>.json` holds what the
 * baseline records about one source file: its `size` (item totals at the last
 * refresh) and, for a classified file, its `pin`. One file per source file, so
 * two changes conflict over the baseline only when they record the same source
 * file. A single JSON file (until 2026-12) made neighbouring lines of unrelated
 * changes conflict, and git conflicts on adjacent lines as well as on the same
 * one: three pull requests were ejected from the merge queue in one hour.
 */

import { execFileSync } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const packageRoot = process.env.COVERAGE_POLICY_ROOT
  ? resolve(process.env.COVERAGE_POLICY_ROOT)
  : resolve(dirname(fileURLToPath(import.meta.url)), '..');

const POLICY_PATH = join(packageRoot, 'coverage-policy.json');
/** The baseline: `total.json` plus one `files/<source path>.json` per source file. */
const BASELINE_DIR = join(packageRoot, 'coverage-baseline');
const BASELINE_TOTAL = 'total.json';
const BASELINE_FILES = 'files';
/** The single-file baseline the directory replaced; read only from an older base revision. */
const LEGACY_BASELINE_PATH = join(packageRoot, 'coverage-baseline.json');
const METRICS = ['statements', 'branches', 'functions', 'lines'];
/**
 * The baseline's format. 1 (no `schemaVersion` key) held floored percentages;
 * 2 holds uncovered-item counts. Bump it whenever the meaning of a number in
 * the baseline changes, so an old file can never be read as a new one. The
 * move from one file to a directory changed no number, so it kept 2.
 */
const BASELINE_SCHEMA_VERSION = 2;

/** How to get back here from a laptop. Printed with every failure. */
const REPRO =
  'reproduce locally:\n' +
  '    bun run --cwd packages/frontend test:coverage\n' +
  '    bun run --cwd packages/frontend coverage:check';

function parseArguments(argv) {
  const options = { record: false, refresh: false, coverageDir: 'coverage', base: null };
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (argument === '--record') options.record = true;
    else if (argument === '--refresh') options.refresh = true;
    else if (argument === '--coverage-dir') options.coverageDir = argv[++index];
    else if (argument === '--base') options.base = argv[++index];
    else throw new Error(`unrecognised argument: ${argument}`);
  }
  return options;
}

function readJson(path) {
  return JSON.parse(readFileSync(path, 'utf8'));
}

/**
 * A glob matcher for the shapes the policy file is allowed to use: `**` spans
 * directories, `*` does not, everything else is literal. Deliberately small —
 * an unsupported construct must THROW rather than silently match nothing, which
 * is how a glob typo turns a domain into an empty set and the gate into a
 * formality.
 */
function globToRegExp(pattern) {
  if (/[?[\]{}()!+@]/.test(pattern)) {
    throw new Error(
      `coverage-policy.json: unsupported glob syntax in "${pattern}" — ` +
        'only `**`, `*` and literal path segments are understood',
    );
  }
  let source = '^';
  for (let index = 0; index < pattern.length; index += 1) {
    const character = pattern[index];
    if (character === '*') {
      if (pattern[index + 1] === '*') {
        // `dir/**/x` must also match `dir/x`, so the slash is optional.
        if (pattern[index + 2] === '/') {
          source += '(?:[^/]+/)*';
          index += 2;
        } else {
          source += '.*';
          index += 1;
        }
      } else {
        source += '[^/]*';
      }
      continue;
    }
    source += character.replace(/[.^$\\|]/g, '\\$&');
  }
  return new RegExp(`${source}$`);
}

function matchesAny(path, patterns) {
  return patterns.some((pattern) => globToRegExp(pattern).test(path));
}

/**
 * Every source file under the package, as paths relative to the package root:
 * TypeScript and Bloom's own language (`.bloom`), as Jest's `collectCoverageFrom`
 * reports them. Like that list, it leaves out the language's build cache
 * (`.bloom/`) and the manifests (`Package.bloom`, each module's `Module.bloom`),
 * which are not code a test runs.
 */
function collectSourceFiles(directory, collected) {
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const full = join(directory, entry.name);
    const relativePath = relative(packageRoot, full);
    if (
      entry.isDirectory() &&
      /^(?:node_modules|android|ios|dist|\.expo|\.bloom|coverage|coverage-baseline|assets|locales|public)$/.test(
        entry.name,
      )
    ) {
      continue;
    }
    if (entry.isDirectory()) collectSourceFiles(full, collected);
    else if (/\.tsx?$/.test(entry.name)) collected.push(relativePath);
    else if (
      /\.bloom$/.test(entry.name) &&
      relativePath !== 'Package.bloom' &&
      entry.name !== 'Module.bloom'
    ) {
      collected.push(relativePath);
    }
  }
  return collected;
}

/** Coverage percentages for one file, or `null` when the report omits it. */
function percentagesFor(report, relativePath) {
  const entry = report[join(packageRoot, relativePath)];
  if (!entry) return null;
  const percentages = {};
  for (const metric of METRICS) percentages[metric] = entry[metric].pct;
  return percentages;
}

/** `{ metric: [covered, total] }` for one report entry (a file, or `total`). */
function countsOf(entry) {
  const counts = {};
  for (const metric of METRICS) counts[metric] = [entry[metric].covered, entry[metric].total];
  return counts;
}

/** `{ path: [statements, branches, functions, lines] }` item totals per file. */
function sizesOf(report) {
  const sizes = {};
  for (const key of Object.keys(report).sort()) {
    if (key === 'total') continue;
    sizes[relative(packageRoot, key)] = METRICS.map((metric) => report[key][metric].total);
  }
  return sizes;
}

/**
 * Items ADDED to the code between two size maps: each file's growth, never its
 * shrinkage, summed. A file absent from `before` grew from nothing.
 */
function growthBetween(before, after, metricIndex) {
  let growth = 0;
  for (const [path, size] of Object.entries(after)) {
    growth += Math.max(0, size[metricIndex] - (before[path]?.[metricIndex] ?? 0));
  }
  return growth;
}

/**
 * THE RULE (see the header): from an anchor of [covered, total] with `growth`
 * items added since, may `uncovered` items be uncovered now? Integers only:
 * uncovered * T <= U * T + growth * U. An anchor of no items has no rate to
 * extend, so it allows nothing uncovered (a file that was empty at 100%).
 * `allowed` and `slack` are for messages, never for the decision.
 */
function judge([covered, total], growth, uncovered) {
  const anchorUncovered = total - covered;
  if (total === 0) return { ok: uncovered <= 0, allowed: 0, slack: -uncovered };
  const limit = anchorUncovered * total + growth * anchorUncovered;
  return {
    ok: uncovered * total <= limit,
    allowed: Math.floor(limit / total),
    slack: (limit - uncovered * total) / total,
  };
}

/** A path relative to some directory, with `/` separators whatever the platform. */
function slashed(path) {
  return path.split(sep).join('/');
}

/** One source file's baseline entry as written: `size` and `pin` on a line each. */
function serialiseEntry({ size, pin }) {
  const fields = [];
  if (size) fields.push(`  "size": ${JSON.stringify(size)}`);
  if (pin) fields.push(`  "pin": ${JSON.stringify(pin)}`);
  return `{\n${fields.join(',\n')}\n}\n`;
}

/**
 * The in-memory baseline, `{ schemaVersion, total, pins, sizes }`, from its
 * `total.json` and its per-file entries (`[source path, { size, pin }]`).
 */
function assembleBaseline(totalFile, entries) {
  const pins = {};
  const sizes = {};
  for (const [path, entry] of [...entries].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
    if (entry.pin) pins[path] = entry.pin;
    if (entry.size) sizes[path] = entry.size;
  }
  return { schemaVersion: totalFile.schemaVersion, total: totalFile.total, pins, sizes };
}

/** Every `.json` file under `directory`, as paths relative to it. */
function listJsonFiles(directory, prefix = '', collected = []) {
  if (!existsSync(directory)) return collected;
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const path = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) listJsonFiles(join(directory, entry.name), path, collected);
    else if (entry.name.endsWith('.json')) collected.push(path);
  }
  return collected;
}

/**
 * The working tree's baseline, or `null` when there is none. A `total.json`
 * that is missing reads as `{}`, which the schema check refuses.
 */
function readBaselineDirectory() {
  if (!existsSync(BASELINE_DIR)) return null;
  const totalPath = join(BASELINE_DIR, BASELINE_TOTAL);
  const totalFile = existsSync(totalPath) ? readJson(totalPath) : {};
  const filesDir = join(BASELINE_DIR, BASELINE_FILES);
  const entries = listJsonFiles(filesDir).map((path) => [
    path.slice(0, -'.json'.length),
    readJson(join(filesDir, path)),
  ]);
  return assembleBaseline(totalFile, entries);
}

/** Remove `directory` and its parents up to `stop` while they are empty. */
function pruneEmptyDirectories(directory, stop) {
  let current = directory;
  while (current !== stop && current.startsWith(stop) && readdirSync(current).length === 0) {
    rmdirSync(current);
    current = dirname(current);
  }
}

/**
 * Write the baseline as `--record` does: `total.json`, and one file per source
 * file that has a size or a pin. A file whose entry is unchanged is left
 * untouched; one whose source file has no entry any more is removed.
 */
function writeBaselineDirectory(baselineFile) {
  mkdirSync(BASELINE_DIR, { recursive: true });
  writeFileSync(
    join(BASELINE_DIR, BASELINE_TOTAL),
    '{\n' +
      `  "$comment": ${JSON.stringify(baselineFile.$comment)},\n` +
      `  "schemaVersion": ${baselineFile.schemaVersion},\n` +
      `  "total": ${JSON.stringify(baselineFile.total)}\n` +
      '}\n',
  );
  const wanted = new Map();
  for (const [path, size] of Object.entries(baselineFile.sizes)) wanted.set(path, { size });
  for (const [path, pin] of Object.entries(baselineFile.pins)) {
    wanted.set(path, { ...wanted.get(path), pin });
  }
  const filesDir = join(BASELINE_DIR, BASELINE_FILES);
  for (const path of listJsonFiles(filesDir)) {
    if (wanted.has(path.slice(0, -'.json'.length))) continue;
    const full = join(filesDir, path);
    rmSync(full);
    pruneEmptyDirectories(dirname(full), filesDir);
  }
  for (const [path, entry] of wanted) {
    const full = join(filesDir, `${path}.json`);
    const contents = serialiseEntry(entry);
    if (existsSync(full) && readFileSync(full, 'utf8') === contents) continue;
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, contents);
  }
}

/**
 * Translate a schema-1 baseline (percentages) for the base-revision comparison.
 * Its totals were exact counts, so they anchor as they are; it held no sizes,
 * so growth falls back to the net change of the total. Its pins were floors of
 * p% that passed while the report's two-decimal pct was at least p, i.e. while
 * C/T >= (p - 0.005)/100: such a pin becomes an anchor of the CURRENT pin's own
 * size, so the converted file is held to exactly what the percentage allowed.
 * Used only while a base revision predates schema 2; dead after that.
 */
function fromPercentageBaseline(old, current) {
  const total = {};
  for (const metric of METRICS)
    total[metric] = [old.total[metric].covered, old.total[metric].total];
  const pins = {};
  for (const [path, pin] of Object.entries(old.pins)) {
    pins[path] = {};
    const now = current.pins[path];
    if (!now) continue; // Left empty: the unpinned-while-it-exists check still sees it.
    for (const metric of METRICS) {
      const size = now[metric][1];
      const minimumCovered = Math.ceil(((pin[metric] - 0.005) * size) / 100 - 1e-9);
      pins[path][metric] = [Math.max(0, minimumCovered), size];
    }
  }
  return { schemaVersion: BASELINE_SCHEMA_VERSION, total, pins, sizes: null };
}

const BASELINE_COMMENT =
  'Machine-recorded by `bun run --cwd packages/frontend coverage:record`, like every ' +
  "file under files/. Counts, never percentages: `total` here and each file's `pin` " +
  "are [covered, total] per metric, and each file's `size` is its [statements, " +
  'branches, functions, lines] totals at the last refresh, from which the check works ' +
  'out how much code was ADDED since. Added code may be ' +
  'uncovered at the recorded rate; nothing covered may become uncovered. Do not ' +
  'hand-edit: a looser number here is a looser gate, and the base-revision check ' +
  'refuses one that is not listed in allowedBaselineRelaxations.';

/**
 * The single-file baseline left in the tree (a rebase that kept it, say) would
 * be ignored while looking like the gate's numbers, so it is refused.
 */
function refuseLegacyBaseline(what) {
  if (!existsSync(LEGACY_BASELINE_PATH)) return;
  console.error(
    `Coverage policy: ${what} — coverage-baseline.json is the old single-file baseline.\n` +
      '  The baseline is the coverage-baseline/ directory now (one file per source file),\n' +
      '  so this file is read by nothing. Remove it; a pin your change needs is written by\n' +
      '  `coverage:record` into the directory:\n' +
      '    git rm packages/frontend/coverage-baseline.json\n' +
      '    bun run --cwd packages/frontend coverage:record',
  );
  process.exit(1);
}

/* ------------------------------------------------------------------ */
/* Load                                                                */
/* ------------------------------------------------------------------ */

const options = parseArguments(process.argv.slice(2));
const policy = readJson(POLICY_PATH);
const summaryPath = resolve(packageRoot, options.coverageDir, 'coverage-summary.json');

if (!existsSync(summaryPath)) {
  console.error(
    `Coverage policy: no report at ${summaryPath}.\n` +
      '  The policy is evaluated against the report `test:coverage` writes; without\n' +
      '  one there is nothing to measure and a pass would mean nothing.\n' +
      `  ${REPRO}`,
  );
  process.exit(1);
}

const report = readJson(summaryPath);
const reportedFiles = Object.keys(report).filter((key) => key !== 'total');

const everySourceFile = collectSourceFiles(packageRoot, []);
const allSourceFiles = everySourceFile.filter((path) => !matchesAny(path, policy.globalExcludes));
const testFiles = everySourceFile.filter((path) => /\.test\.tsx?$/.test(path));
const snapshotUsers = testFiles.filter((path) =>
  /toMatch(?:Inline)?Snapshot\s*\(/.test(readFileSync(join(packageRoot, path), 'utf8')),
);

/** Domain membership: path -> the id of the first domain that claims it. */
const domainOf = new Map();
for (const domain of policy.domains) {
  for (const path of allSourceFiles) {
    if (domainOf.has(path)) continue;
    if (!matchesAny(path, domain.include)) continue;
    if (domain.exclude && matchesAny(path, domain.exclude)) continue;
    domainOf.set(path, domain.id);
  }
}
const domainFiles = [...domainOf.keys()].sort();

/* ------------------------------------------------------------------ */
/* Record                                                              */
/* ------------------------------------------------------------------ */

if (options.record) {
  const measuredPins = {};
  const missing = [];
  for (const path of domainFiles) {
    if (policy.unenforceable[path]) continue;
    const entry = report[join(packageRoot, path)];
    if (!entry) {
      missing.push(path);
      continue;
    }
    measuredPins[path] = countsOf(entry);
  }
  if (missing.length > 0) {
    console.error(
      'Coverage policy: cannot record — the report omits domain files, so the\n' +
        '  baseline would silently stop covering them:\n' +
        missing.map((path) => `    ${path}`).join('\n'),
    );
    process.exit(1);
  }
  refuseLegacyBaseline('cannot record');
  const previous = readBaselineDirectory();
  const refresh = options.refresh || previous?.schemaVersion !== BASELINE_SCHEMA_VERSION;
  // Without --refresh only the SET of pins changes: a new file is anchored at its
  // measurement, a file that left the domains loses its pin, and every other
  // number stays byte-identical. Re-anchoring the totals is what made any two
  // recording changes conflict in the merge queue, so it happens only on request.
  const pins = {};
  for (const [path, measured] of Object.entries(measuredPins)) {
    pins[path] = !refresh && previous.pins[path] ? previous.pins[path] : measured;
  }
  const next = {
    $comment: BASELINE_COMMENT,
    schemaVersion: BASELINE_SCHEMA_VERSION,
    total: refresh ? countsOf(report.total) : previous.total,
    pins,
    sizes: refresh ? sizesOf(report) : previous.sizes,
  };
  writeBaselineDirectory(next);
  const added = Object.keys(pins).filter((path) => !previous?.pins?.[path]).length;
  const dropped = Object.keys(previous?.pins ?? {}).filter((path) => !pins[path]).length;
  console.log(
    refresh
      ? `Coverage baseline re-anchored at the current measurement: ${Object.keys(pins).length} pinned files, ` +
          METRICS.map(
            (metric) => `${next.total[metric][0]}/${next.total[metric][1]} ${metric}`,
          ).join(', ') +
          ' covered.'
      : `Coverage baseline recorded: ${added} pin(s) added, ${dropped} dropped, everything else ` +
          'unchanged. (`coverage:record -- --refresh` re-anchors every number.)',
  );
  process.exit(0);
}

/* ------------------------------------------------------------------ */
/* Check                                                               */
/* ------------------------------------------------------------------ */

refuseLegacyBaseline('cannot check');
const baseline = readBaselineDirectory();
if (baseline === null) {
  console.error(
    'Frontend coverage policy FAILED\n\n  There is no coverage-baseline/ directory to check against.\n' +
      '  Record one from a full run:\n' +
      '    bun run --cwd packages/frontend test:coverage\n' +
      '    bun run --cwd packages/frontend coverage:record',
  );
  process.exit(1);
}
const failures = [];
const warnings = [];
const fail = (headline, detail) => failures.push(`${headline}\n${detail}`);

/*
 * 0. The baseline has to be in the format this script reads.
 *
 * Absent-check: a schema-1 baseline holds percentages; read as uncovered counts,
 * a pin of 96 would allow 96 uncovered statements in a file that has three.
 */
if (baseline.schemaVersion !== BASELINE_SCHEMA_VERSION) {
  console.error(
    `Frontend coverage policy FAILED\n\n  coverage-baseline/total.json is schema ${
      baseline.schemaVersion ?? 1
    }; this script reads schema ${BASELINE_SCHEMA_VERSION} (uncovered counts).\n` +
      '  Re-record it from a full run:\n' +
      '    bun run --cwd packages/frontend test:coverage\n' +
      '    bun run --cwd packages/frontend coverage:record',
  );
  process.exit(1);
}

/*
 * 1. The report has to be a real one.
 *
 * Absent-check: a truncated report, or one written by a run that collapsed
 * after two suites, produces exactly the coverage numbers of a codebase with
 * no code — and every ratchet below would read that as an improvement.
 */
if (reportedFiles.length < policy.minimumFilesInReport) {
  fail(
    `Coverage report holds ${reportedFiles.length} files, below the ${policy.minimumFilesInReport} floor.`,
    '  A short report is what a collapsed run looks like, and every check below\n' +
      '  would read it as an improvement rather than a failure.\n' +
      `  ${REPRO}`,
  );
}

/*
 * 2. Classification completeness.
 *
 * Absent-check: without this, adding `services/newThing.ts` with no tests moves
 * the global number by a rounding error and nothing else — which is the exact
 * hole issue #700 opens with.
 */
const unclassified = domainFiles.filter(
  (path) => !baseline.pins[path] && !policy.unenforceable[path],
);
if (unclassified.length > 0) {
  fail(
    `${unclassified.length} behavioural-logic file(s) are inside a coverage domain but classified nowhere:`,
    `${unclassified.map((path) => `    ${path}  (domain: ${domainOf.get(path)})`).join('\n')}\n` +
      '  Cover it and record the pin, or add it to `unenforceable` in\n' +
      '  coverage-policy.json with a reason and bump `expectedCounts.unenforceable`.\n' +
      '    bun run --cwd packages/frontend coverage:record\n' +
      `  ${REPRO}`,
  );
}

/*
 * 2b. Every domain file has to APPEAR in the report.
 *
 * Measured on this repository, and the reason this check exists: a syntax error
 * inserted into `lib/socketBfcache.web.ts` left `test:coverage` at exit 0 with
 * 165/165 suites passing, printed only `Failed to collect coverage from …` into
 * the log, and dropped the file out of the denominator — so overall statements
 * went UP, 28.34% to 28.35%. Every percentage-based check in this file reads
 * that as an improvement. The one signal that does not lie is the file's
 * absence from the report, so that is what is asserted.
 *
 * Absent-check: without it, the cheapest way to satisfy a coverage floor is to
 * make a file unparseable.
 */
const absentFromReport = domainFiles.filter(
  (path) => !Object.hasOwn(report, join(packageRoot, path)),
);
if (absentFromReport.length > 0) {
  fail(
    `${absentFromReport.length} behavioural-logic file(s) are missing from the coverage report:`,
    `${absentFromReport.map((path) => `    ${path}`).join('\n')}\n` +
      '  jest reports `Failed to collect coverage from <file>` and carries on at exit\n' +
      '  0, so a file that cannot be parsed simply leaves the denominator and every\n' +
      "  percentage here IMPROVES. Search the run's output for that line.\n" +
      `  ${REPRO}`,
  );
}

/*
 * 3. No stale entries anywhere.
 *
 * Absent-check: a pin naming a deleted file is a pin that can never fail, and a
 * policy that accumulates them decays into a list of nothing.
 */
const domainFileSet = new Set(domainFiles);
const staleEntries = [];
for (const [label, paths] of [
  ['pins', Object.keys(baseline.pins)],
  ['unenforceable', Object.keys(policy.unenforceable)],
  ['belowBarExemptions', Object.keys(policy.belowBarExemptions)],
  ['criticalPaths', Object.values(policy.criticalPaths).flat()],
]) {
  for (const path of paths) {
    if (!existsSync(join(packageRoot, path))) {
      staleEntries.push(`${label}: ${path} — no such file`);
    } else if (!domainFileSet.has(path)) {
      staleEntries.push(`${label}: ${path} — matched by no domain glob`);
    }
  }
}
if (staleEntries.length > 0) {
  fail(
    `${staleEntries.length} coverage-policy entr(ies) no longer describe anything:`,
    `${staleEntries.map((entry) => `    ${entry}`).join('\n')}\n` +
      '  Remove them (`coverage:record` drops stale pins) and, for a hand-curated\n' +
      '  list, adjust its `expectedCounts` entry in coverage-policy.json.',
  );
}

/*
 * 4. Exact counts of the hand-curated lists.
 *
 * Absent-check: a floor ("at most N exemptions") is satisfied by every value
 * below it, so a list that shrinks by accident — losing a critical path from
 * the bar — reads as an improvement. Only equality notices both directions.
 *
 * Domain files and pins are not counted: both are derived, and checks 2 and 3
 * already fail a domain file with no pin and a pin with no domain file. A count
 * of them only made two pull requests that each add a file make the same +1
 * edit, which git merges cleanly and the merge queue then rejects.
 */
const actualCounts = {
  unenforceable: Object.keys(policy.unenforceable).length,
  belowBarExemptions: Object.keys(policy.belowBarExemptions).length,
  criticalPaths: new Set(Object.values(policy.criticalPaths).flat()).size,
  snapshotAssertions: snapshotUsers.length,
};
for (const [name, expected] of Object.entries(policy.expectedCounts)) {
  if (actualCounts[name] !== expected) {
    fail(
      `coverage-policy.json expects ${expected} ${name}, found ${actualCounts[name]}.`,
      '  Every one of these lists is a way to switch the gate off quietly, so each\n' +
        '  carries an exact count rather than a bound. If the change is intended,\n' +
        '  edit `expectedCounts` in the same commit and say why in the message.',
    );
  }
}

/*
 * 5. Per-file pins.
 *
 * Absent-check: the global percentage moves by ~0.1 point when one store loses
 * every test, so nothing aggregate can see it. A pin holds its file to the rule
 * from its own anchor: deleting code from it never trips it, losing a test
 * always does, and code added to it must be covered at least as well as the
 * file already was.
 */
const pinFailures = [];
for (const [path, pin] of Object.entries(baseline.pins)) {
  const entry = report[join(packageRoot, path)];
  if (!entry) {
    pinFailures.push(`${path}: absent from the coverage report entirely`);
    continue;
  }
  const measured = countsOf(entry);
  for (const metric of METRICS) {
    const [covered, total] = measured[metric];
    const growth = Math.max(0, total - pin[metric][1]);
    const verdict = judge(pin[metric], growth, total - covered);
    if (!verdict.ok) {
      pinFailures.push(
        `${path}: ${total - covered} uncovered ${metric}, at most ${verdict.allowed} allowed ` +
          `(pinned at ${pin[metric][0]}/${pin[metric][1]} covered, ${growth} added since)`,
      );
    }
  }
}
if (pinFailures.length > 0) {
  fail(
    `${pinFailures.length} file(s) have more uncovered code than their pin allows:`,
    `${pinFailures.map((entry) => `    ${entry}`).join('\n')}\n` +
      '  A test stopped exercising the file, or code was added to it that is\n' +
      '  covered worse than the file already was. Cover it rather than\n' +
      '  re-recording — a looser pin needs an entry in `allowedBaselineRelaxations`.\n' +
      `  ${REPRO}`,
  );
}

/*
 * 6. The critical-path bar.
 *
 * Absent-check: pins alone say "no worse than yesterday", which for a file at
 * 0% is no statement at all. The bar is what says "this particular code is not
 * allowed to be at 0%".
 */
const criticalPaths = new Map();
for (const [area, paths] of Object.entries(policy.criticalPaths)) {
  for (const path of paths) {
    criticalPaths.set(path, area);
  }
}
const barFailures = [];
for (const [path, area] of criticalPaths) {
  if (policy.unenforceable[path]) {
    barFailures.push(
      `${path} (${area}): listed as unenforceable, so it cannot also be a critical path`,
    );
    continue;
  }
  if (policy.belowBarExemptions[path]) continue;
  const percentages = percentagesFor(report, path);
  if (!percentages) {
    barFailures.push(`${path} (${area}): absent from the coverage report`);
    continue;
  }
  for (const [metric, minimum] of Object.entries(policy.criticalPathBar)) {
    if (percentages[metric] < minimum) {
      barFailures.push(
        `${path} (${area}): ${metric} ${percentages[metric]}% is below the ` +
          `critical-path bar of ${minimum}%`,
      );
    }
  }
}
if (barFailures.length > 0) {
  fail(
    `${barFailures.length} critical-path file(s) are under the bar:`,
    `${barFailures.map((entry) => `    ${entry}`).join('\n')}\n` +
      '  These are the seven areas issue #700 names — session and account\n' +
      '  switching, composer and post mutations, query keys and invalidation,\n' +
      '  permissions and channels, federation-facing state, deep links and share\n' +
      '  intents, feed pagination and restoration. Raise the coverage; an entry in\n' +
      '  `belowBarExemptions` needs a reason, a date and a bumped exact count.\n' +
      `  ${REPRO}`,
  );
}

/*
 * 7. An exemption that no longer exempts anything must go.
 *
 * Absent-check: without this the list only ever grows, and every entry that
 * became true again keeps sitting there ready to excuse a future regression.
 */
const spentExemptions = Object.keys(policy.belowBarExemptions).filter((path) => {
  const percentages = percentagesFor(report, path);
  if (!percentages) return false;
  return Object.entries(policy.criticalPathBar).every(
    ([metric, minimum]) => percentages[metric] >= minimum,
  );
});
if (spentExemptions.length > 0) {
  fail(
    `${spentExemptions.length} below-bar exemption(s) now clear the bar and must be removed:`,
    `${spentExemptions.map((path) => `    ${path}`).join('\n')}\n` +
      '  Leaving them would hold the door open for a regression that has already\n' +
      '  been fixed. Delete the entries and decrement `expectedCounts`.',
  );
}

/*
 * 8. A web fork with real coverage is not unenforceable, and one without any is.
 *
 * jest-expo resolves the NATIVE platform extension, so `import './X'` never
 * loads `X.web.tsx` — measured on this repo, a syntax error in `Feed.web.tsx`
 * left the suite green. A test that names `../X.web` explicitly does load it,
 * which is why three web forks here carry real coverage. The distinction is
 * invisible in the numbers, so the policy pins it.
 */
const webForkFailures = [];
for (const path of domainFiles) {
  if (!/\.web\.tsx?$/.test(path)) continue;
  const percentages = percentagesFor(report, path);
  const covered = percentages ? report[join(packageRoot, path)].statements.covered : 0;
  const listed = Boolean(policy.unenforceable[path]);
  if (covered > 0 && listed) {
    webForkFailures.push(
      `${path}: has ${covered} covered statements, so it is reachable from the suite — ` +
        'move it out of `unenforceable` and pin it',
    );
  }
  if (covered === 0 && !listed && report[join(packageRoot, path)]?.statements.total > 0) {
    webForkFailures.push(
      `${path}: a web fork with no coverage must be listed in \`unenforceable\` — ` +
        'jest resolves the native extension, so nothing implicit can ever load it',
    );
  }
}
if (webForkFailures.length > 0) {
  fail(
    `${webForkFailures.length} web-fork classification problem(s):`,
    `${webForkFailures.map((entry) => `    ${entry}`).join('\n')}`,
  );
}

/*
 * 9. The global ratchet, both directions.
 *
 * Absent-check downward: a pull request could delete a whole domain's tests and
 * land under the old package.json floor, which sat 13.5 points below the
 * measurement. Absent-check upward: without it the baseline never refreshes,
 * and tests added today could be deleted next month against a baseline that
 * still allows their absence.
 *
 * The stale-baseline half (more than the allowance INSIDE the rule) is advisory
 * in CI (COVERAGE_POLICY_STALE_BASELINE=warn): two changes that each re-anchor
 * the baseline conflict, and two queued changes that each bank less than the
 * allowance can bank more together. `main` turns the ratchet instead: the daily
 * `coverage-reanchor` workflow runs this check with the variable unset, and
 * when it fails re-anchors and opens an auto-merging pull request.
 */
const staleIsWarning = process.env.COVERAGE_POLICY_STALE_BASELINE === 'warn';
const STALE_IN_A_PULL_REQUEST =
  '\n  A pull request does not need the refresh: CI only warns here\n' +
  '  (COVERAGE_POLICY_STALE_BASELINE=warn), and a refresh rewrites every number,\n' +
  '  so it conflicts with every other open change. Run plain `coverage:record`\n' +
  '  only when a file needs a pin. Reproduce the CI verdict with\n' +
  '    COVERAGE_POLICY_STALE_BASELINE=warn bun run --cwd packages/frontend coverage:check';
let staleHintShown = false;
const measuredSizes = sizesOf(report);
for (const [index, metric] of METRICS.entries()) {
  const covered = report.total[metric].covered;
  const total = report.total[metric].total;
  const uncovered = total - covered;
  const [anchorCovered, anchorTotal] = baseline.total[metric];
  const growth = growthBetween(baseline.sizes, measuredSizes, index);
  const verdict = judge(baseline.total[metric], growth, uncovered);
  const anchorRate =
    anchorTotal === 0 ? 100 : Math.round((anchorCovered / anchorTotal) * 10000) / 100;
  const counts =
    `${covered}/${total} covered now (${report.total[metric].pct}%); the baseline holds ` +
    `${anchorCovered}/${anchorTotal} (${anchorRate}%), and ${growth} ${metric} were added since`;
  if (!verdict.ok) {
    fail(
      `Overall ${metric}: ${uncovered} uncovered, at most ${verdict.allowed} allowed.`,
      `  ${counts}.\n` +
        `  Added code may be uncovered at the baseline's rate (${Math.round((100 - anchorRate) * 100) / 100}%);\n` +
        '  nothing that was covered may become uncovered. This change added code\n' +
        '  covered worse than that, or a test stopped running something. Deleting\n' +
        '  code never trips this. Accepting it on purpose takes an\n' +
        '  `allowedBaselineRelaxations` entry and `coverage:record -- --refresh`.\n' +
        `  ${REPRO}`,
    );
  } else if (verdict.slack > policy.uncoveredSlackAllowance[metric]) {
    const headline = `Overall ${metric}: ${uncovered} uncovered, ${Math.floor(verdict.slack)} fewer than the ${verdict.allowed} allowed.`;
    const detail =
      `  ${counts}.\n` +
      '  A stale baseline is a ratchet that stopped turning: those items could\n' +
      '  become uncovered again later without a word. The daily coverage-reanchor\n' +
      '  workflow re-anchors main; to do it by hand:\n' +
      '    bun run --cwd packages/frontend coverage:record -- --refresh\n' +
      `  (the allowance before this fires is ${policy.uncoveredSlackAllowance[metric]} uncovered ${metric}).`;
    if (staleIsWarning) warnings.push(`${headline}\n${detail}`);
    else {
      fail(headline, staleHintShown ? detail : detail + STALE_IN_A_PULL_REQUEST);
      staleHintShown = true;
    }
  }
}

/*
 * 10. The baseline may not relax against the base revision.
 *
 * Absent-check: every check above reads the committed baseline, so a pull
 * request that raises the recorded uncovered counts in the same commit that
 * removes the tests passes all of them. This is the only check that makes the
 * ratchet a ratchet rather than a self-service dial.
 *
 * An `allowedBaselineRelaxations` entry belongs to the change that ADDS it: only
 * an entry absent from the base revision's policy excuses a relaxation. One that
 * merged earlier is inherited history. It excuses nothing and is checked for
 * nothing, so the next change in the merge queue neither trips over it nor
 * gets to lean on it, and nobody has to come back to delete it.
 */
const declaredRelaxations = new Set();
const observedRelaxations = new Set();
// `||`, not `??`: on a workflow_dispatch run GitHub supplies an EMPTY string for
// both `base_ref` and `event.before`, and an empty base resolves to nothing, so
// the check would fail every manual run rather than compare against main.
const baseRevision = options.base || process.env.COVERAGE_POLICY_BASE || 'origin/main';

let repositoryRoot = null;
try {
  repositoryRoot = execFileSync('git', ['rev-parse', '--show-toplevel'], {
    cwd: packageRoot,
    encoding: 'utf8',
  }).trim();
} catch {
  repositoryRoot = null;
}

if (repositoryRoot === null) {
  fail(
    "Cannot resolve a git repository, so the baseline's own direction is unchecked.",
    '  Every other check reads the committed baseline; without this one a change\n' +
      '  may loosen the baseline and remove the tests in a single commit.\n' +
      '  Run this from a checkout, and pass `--base <rev>` in CI.',
  );
} else {
  /**
   * `path` as committed at the base revision, or `null` when the base predates
   * the file — distinguishable from a broken base because the revision itself
   * has resolved by the time this is called.
   */
  const readAtBase = (path) => {
    try {
      return JSON.parse(
        execFileSync('git', ['show', `${baseRevision}:${relative(repositoryRoot, path)}`], {
          cwd: repositoryRoot,
          encoding: 'utf8',
          stdio: ['ignore', 'pipe', 'ignore'],
        }),
      );
    } catch {
      return null;
    }
  };
  /**
   * The baseline directory as committed at the base revision, or `null` when
   * the base has none. Read with one `ls-tree` and one `cat-file --batch`, not
   * a `git show` per file.
   */
  const readBaselineDirectoryAtBase = () => {
    const prefix = `${slashed(relative(repositoryRoot, BASELINE_DIR))}/`;
    const listing = execFileSync('git', ['ls-tree', '-r', '-z', baseRevision, '--', prefix], {
      cwd: repositoryRoot,
      encoding: 'utf8',
      maxBuffer: 1 << 28,
    });
    const blobs = [];
    for (const line of listing.split('\0')) {
      const tab = line.indexOf('\t');
      if (tab < 0) continue;
      const [, type, oid] = line.slice(0, tab).split(' ');
      if (type === 'blob') blobs.push({ oid, path: line.slice(tab + 1).slice(prefix.length) });
    }
    if (blobs.length === 0) return null;
    const batch = execFileSync('git', ['cat-file', '--batch'], {
      cwd: repositoryRoot,
      input: `${blobs.map((blob) => blob.oid).join('\n')}\n`,
      maxBuffer: 1 << 28,
    });
    // Each object is `<oid> blob <size>\n<content>\n`, in the order asked for.
    let offset = 0;
    const contents = new Map();
    for (const blob of blobs) {
      const headerEnd = batch.indexOf(10, offset);
      const size = Number(batch.subarray(offset, headerEnd).toString('utf8').split(' ')[2]);
      const start = headerEnd + 1;
      contents.set(blob.path, JSON.parse(batch.subarray(start, start + size).toString('utf8')));
      offset = start + size + 1;
    }
    const filesPrefix = `${BASELINE_FILES}/`;
    const entries = [...contents]
      .filter(([path]) => path.startsWith(filesPrefix) && path.endsWith('.json'))
      .map(([path, entry]) => [path.slice(filesPrefix.length, -'.json'.length), entry]);
    return assembleBaseline(contents.get(BASELINE_TOTAL) ?? {}, entries);
  };
  let baseBaseline = null;
  let baseResolves = true;
  try {
    execFileSync('git', ['rev-parse', '--verify', '--quiet', `${baseRevision}^{commit}`], {
      cwd: repositoryRoot,
      stdio: 'ignore',
    });
  } catch {
    baseResolves = false;
  }
  if (!baseResolves) {
    fail(
      `The base revision \`${baseRevision}\` does not resolve in this checkout.`,
      '  Not skipped on purpose: an unresolvable base and a base with no regression\n' +
        '  look identical, and treating them the same is how this check would stop\n' +
        '  measuring. Fetch the base branch, or pass `--base <rev>`.',
    );
  } else {
    // The directory when the base has one; before the split, the single file,
    // and before schema 2, that file's percentages converted.
    baseBaseline = readBaselineDirectoryAtBase();
    if (baseBaseline === null) {
      baseBaseline = readAtBase(LEGACY_BASELINE_PATH);
      if (baseBaseline && baseBaseline.schemaVersion === undefined) {
        baseBaseline = fromPercentageBaseline(baseBaseline, baseline);
      }
    }
    if (baseBaseline && baseBaseline.schemaVersion !== BASELINE_SCHEMA_VERSION) {
      fail(
        `\`${baseRevision}\`'s coverage baseline is schema ${baseBaseline.schemaVersion}, which this script cannot read.`,
        '  Rebase onto the base branch so both sides share a format.',
      );
      baseBaseline = null;
    }
    const inherited = new Set(
      (readAtBase(POLICY_PATH)?.allowedBaselineRelaxations ?? []).map((entry) =>
        JSON.stringify(entry),
      ),
    );
    for (const entry of policy.allowedBaselineRelaxations) {
      if (!inherited.has(JSON.stringify(entry))) {
        declaredRelaxations.add(`${entry.path}:${entry.metric}`);
      }
    }
  }

  if (baseBaseline) {
    // The committed baseline is held to the same rule as a measurement: whatever
    // the base revision recorded, the new numbers must be reachable from it by
    // adding code at its rate and deleting code. Re-anchoring a tree that passes
    // the check therefore always passes here, and nothing looser does.
    const regressions = [];
    for (const [index, metric] of METRICS.entries()) {
      const key = `total:${metric}`;
      const [covered, total] = baseline.total[metric];
      const growth = baseBaseline.sizes
        ? growthBetween(baseBaseline.sizes, baseline.sizes, index)
        : Math.max(0, total - baseBaseline.total[metric][1]);
      if (!judge(baseBaseline.total[metric], growth, total - covered).ok) {
        observedRelaxations.add(key);
        if (!declaredRelaxations.has(key)) {
          regressions.push(
            `total ${metric}: recorded ${covered}/${total} covered, which ` +
              `${baseBaseline.total[metric][0]}/${baseBaseline.total[metric][1]} does not allow`,
          );
        }
      }
    }
    for (const [path, basePin] of Object.entries(baseBaseline.pins)) {
      const pin = baseline.pins[path];
      if (!pin) {
        if (existsSync(join(packageRoot, path))) {
          regressions.push(
            `${path}: pinned on ${baseRevision}, unpinned here while the file still exists`,
          );
        }
        continue;
      }
      for (const metric of METRICS) {
        const [covered, total] = pin[metric];
        const growth = Math.max(0, total - basePin[metric][1]);
        if (!judge(basePin[metric], growth, total - covered).ok) {
          const key = `${path}:${metric}`;
          observedRelaxations.add(key);
          if (!declaredRelaxations.has(key)) {
            regressions.push(
              `${path}: ${metric} pin recorded at ${covered}/${total} covered, which ` +
                `${basePin[metric][0]}/${basePin[metric][1]} does not allow`,
            );
          }
        }
      }
    }
    if (regressions.length > 0) {
      fail(
        `The recorded baseline is looser than \`${baseRevision}\`'s in ${regressions.length} place(s):`,
        `${regressions.map((entry) => `    ${entry}`).join('\n')}\n` +
          '  Re-recording a looser baseline is how a coverage gate is switched off, so\n' +
          '  each relaxation needs an entry in `allowedBaselineRelaxations` giving the\n' +
          '  path (or `total`), the metric, the date and why more uncovered code is\n' +
          '  being accepted on purpose. Deleting code never needs one.',
      );
    }
  }
}

/*
 * 11. An entry this change adds must excuse a relaxation this change records.
 *
 * Absent-check: otherwise an entry could land ahead of the drop it names and
 * excuse a later one. Inherited entries never reach `declaredRelaxations`, so
 * this cannot fire on an allowance that merged before the change was written.
 */
const unusedRelaxations = [...declaredRelaxations].filter((key) => !observedRelaxations.has(key));
if (unusedRelaxations.length > 0) {
  fail(
    `${unusedRelaxations.length} entr(ies) this change adds to \`allowedBaselineRelaxations\` excuse a relaxation that is not happening:`,
    `${unusedRelaxations.map((key) => `    ${key}`).join('\n')}\n` +
      '  Remove them; an allowance excuses only the relaxation recorded in the same change.',
  );
}

/*
 * 12. The pre-existing jest per-file thresholds stay where they are.
 *
 * Absent-check: `lib/viewerQueryKeys.ts` at 100% is the boundary that keeps one
 * account's cached data away from another, and it is enforced by a number in
 * package.json that any edit can lower. Issue #700 asks explicitly that it stay
 * protected, so the policy asserts the number rather than trusting it.
 */
const packageJson = readJson(join(packageRoot, 'package.json'));
const jestThresholds = packageJson.jest.coverageThreshold ?? {};
for (const [path, required] of Object.entries(policy.jestOwnedThresholds)) {
  const declared = jestThresholds[path];
  if (!declared) {
    fail(
      `package.json no longer declares a jest coverage threshold for ${path}.`,
      '  It is listed in `jestOwnedThresholds` because it protects a boundary that a\n' +
        '  global percentage cannot see. Restore the entry.',
    );
    continue;
  }
  for (const metric of METRICS) {
    if ((declared[metric] ?? 0) < required[metric]) {
      fail(
        `The jest threshold for ${path} was lowered: ${metric} ${declared[metric]}% < ${required[metric]}%.`,
        '  Add the missing assertion instead. This entry exists because the file is\n' +
          '  load-bearing, not because the number was convenient.',
      );
    }
  }
}

/*
 * 13. Snapshots may not be used to inflate the numbers.
 *
 * Absent-check: `toMatchSnapshot()` over a screen covers hundreds of statements
 * while asserting only that today's output equals today's output. There are
 * none in this package today and the policy keeps it that way.
 */
if (testFiles.length < policy.minimumTestFiles) {
  fail(
    `Only ${testFiles.length} test files were scanned, below the ${policy.minimumTestFiles} floor.`,
    '  A scan that reads nothing reports the same clean snapshot result as a\n' +
      '  package with no snapshots in it.',
  );
}
if (snapshotUsers.length !== policy.expectedCounts.snapshotAssertions) {
  fail(
    `${snapshotUsers.length} test file(s) assert against snapshots; the policy allows ` +
      `${policy.expectedCounts.snapshotAssertions}.`,
    `${snapshotUsers.map((path) => `    ${path}`).join('\n')}\n` +
      '  A snapshot over a rendered screen covers hundreds of statements while\n' +
      "  asserting only that today's output equals today's output — coverage without\n" +
      '  confidence, and the cheapest way to satisfy every number above.',
  );
}

/* ------------------------------------------------------------------ */
/* Report                                                              */
/* ------------------------------------------------------------------ */

for (const warning of warnings)
  console.warn(`Coverage policy warning (advisory here):\n  ${warning}\n`);

if (failures.length > 0) {
  console.error('Frontend coverage policy FAILED\n');
  for (const failure of failures) console.error(`  ${failure}\n`);
  console.error(
    `  Policy: packages/frontend/coverage-policy.json\n` +
      `  Baseline: packages/frontend/coverage-baseline/\n` +
      `  Rationale: packages/frontend/docs/TESTING-POLICY.md\n`,
  );
  process.exit(1);
}

console.log(
  'Frontend coverage policy passed.\n' +
    `  ${domainFiles.length} behavioural-logic files in ${policy.domains.length} domains, ` +
    `${Object.keys(baseline.pins).length} pinned, ` +
    `${Object.keys(policy.unenforceable).length} unenforceable.\n` +
    `  ${criticalPaths.size} critical-path files at >= ${policy.criticalPathBar.statements}% statements / ` +
    `${policy.criticalPathBar.branches}% branches, ` +
    `${Object.keys(policy.belowBarExemptions).length} exempted.\n` +
    `  Overall ${report.total.statements.covered}/${report.total.statements.total} statements covered ` +
    `(${report.total.statements.pct}%) against a baseline of ` +
    `${baseline.total.statements[0]}/${baseline.total.statements[1]}, over ${reportedFiles.length} files.`,
);
