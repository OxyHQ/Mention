#!/usr/bin/env bun

/**
 * Enforces the source rules that the backend conventions state in prose and
 * nothing else checked.
 *
 * Each rule is one entry in `RULES`: where it applies, and a function that
 * reads a parsed file and returns the offending nodes. Matching is done on the
 * TypeScript AST, so a rule that is only mentioned in a comment (the places that
 * explain WHY the rule exists) never fires.
 *
 * Rules, and the sentence of the docs each one turns into a check:
 *
 * - `backend-console`: "Use the logger": a stray `console.log` in the API
 *   bypasses pino's redaction and its structured output. `console.warn` and
 *   `console.error` stay allowed; `runtime/globalErrorHandlers.ts` uses them
 *   deliberately before the logger can be trusted. Operator CLIs under
 *   `src/scripts/` print to a terminal on purpose and are out of scope.
 *
 * Gate-writing rules this follows: a vacuity floor per rule (a traversal that
 * silently stops finding files would otherwise report clean forever), comments
 * stripped by construction, and a mutation self-test
 * (`test-validate-source-rules.mjs`).
 */

import { readdir, readFile } from 'node:fs/promises';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

/** Overridable so the self-test can point the real validator at a scratch tree. */
const repositoryRoot = process.env.SOURCE_RULES_ROOT
  ? resolve(process.env.SOURCE_RULES_ROOT)
  : resolve(dirname(fileURLToPath(import.meta.url)), '..');

const SOURCE_EXTENSIONS = /\.(?:tsx?|mts|cts)$/;
const ALWAYS_EXCLUDED = /(?:^|\/)(?:node_modules|dist|build|\.expo|android|ios|__mocks__)(?:\/|$)/;
const TEST_OR_HARNESS =
  /(?:^|\/)(?:__tests__|__perf__|test-support)(?:\/|$)|\.(?:test|spec|perf)\.[cm]?[jt]sx?$/;

const BACKEND_SRC = 'packages/backend/src';

function walk(source, visit) {
  const recurse = (node) => {
    visit(node);
    ts.forEachChild(node, recurse);
  };
  recurse(source);
}

/** Collect every node of `source` for which `match` returns a description. */
function collect(source, match) {
  const hits = [];
  walk(source, (node) => {
    const description = match(node);
    if (description) hits.push({ node, description });
  });
  return hits;
}

const RULES = [
  {
    id: 'backend-console',
    roots: [BACKEND_SRC],
    exclude: (path) => path.startsWith(`${BACKEND_SRC}/scripts/`),
    minimumFiles: 400,
    check: (source) =>
      collect(source, (node) => {
        if (
          ts.isCallExpression(node) &&
          ts.isPropertyAccessExpression(node.expression) &&
          ts.isIdentifier(node.expression.expression) &&
          node.expression.expression.text === 'console' &&
          ['log', 'debug', 'info'].includes(node.expression.name.text)
        ) {
          return `console.${node.expression.name.text}() in API code: use the logger (utils/logger.ts)`;
        }
        return null;
      }),
  },
];

async function collectFiles(directory, collected) {
  let entries;
  try {
    entries = await readdir(directory, { withFileTypes: true });
  } catch {
    return collected;
  }
  for (const entry of entries) {
    const path = join(directory, entry.name);
    const relativePath = relative(repositoryRoot, path).split('\\').join('/');
    if (ALWAYS_EXCLUDED.test(relativePath)) continue;
    if (entry.isDirectory()) {
      await collectFiles(path, collected);
    } else if (SOURCE_EXTENSIONS.test(entry.name) && !TEST_OR_HARNESS.test(relativePath)) {
      collected.push(relativePath);
    }
  }
  return collected;
}

const failures = [];
const filesByRoot = new Map();
const parsed = new Map();

async function parse(path) {
  let source = parsed.get(path);
  if (!source) {
    const contents = await readFile(resolve(repositoryRoot, path), 'utf8');
    source = ts.createSourceFile(
      path,
      contents,
      ts.ScriptTarget.Latest,
      /* setParentNodes */ true,
      path.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
    );
    parsed.set(path, source);
  }
  return source;
}

for (const rule of RULES) {
  const scanned = new Set();
  for (const root of rule.roots) {
    if (!filesByRoot.has(root)) {
      filesByRoot.set(root, await collectFiles(resolve(repositoryRoot, root), []));
    }
    for (const path of filesByRoot.get(root)) {
      if (!rule.exclude?.(path)) scanned.add(path);
    }
  }

  if (scanned.size < rule.minimumFiles) {
    failures.push(
      `[${rule.id}] scanned ${scanned.size} files, expected at least ${rule.minimumFiles}: the traversal is broken or the tree moved`,
    );
    continue;
  }
  const floorProblem = rule.floor?.(scanned);
  if (floorProblem) failures.push(`[${rule.id}] ${floorProblem}`);

  for (const path of scanned) {
    const source = await parse(path);
    for (const { node, description } of rule.check(source, path)) {
      const { line } = source.getLineAndCharacterOfPosition(node.getStart(source));
      failures.push(`[${rule.id}] ${path}:${line + 1}  ${description}`);
    }
  }
}

if (failures.length > 0) {
  console.error(`validate-source-rules: ${failures.length} violation(s)\n`);
  for (const failure of failures) console.error(`  ${failure}`);
  process.exit(1);
}

console.log(
  `validate-source-rules: ${RULES.length} rules clean (${[...filesByRoot.values()].reduce((total, files) => total + files.length, 0)} files scanned)`,
);
