#!/usr/bin/env bun

/**
 * Holds the Bloom app (`packages/frontend`) to its one session.
 *
 * Several screens once told a signed-in reader to sign in: they drew the
 * signed-out prompt and nothing else, never asking the session. The rule since
 * is that whether someone is signed in has ONE source, `MentionSession` over the
 * Oxy account (`state/Session/Session.bloom`), and ONE gate, `SessionGate` /
 * `SessionGateContent` (`components/Home/SessionGate.bloom`): resolving draws a
 * skeleton, signed out the prompt with Oxy's sign-in, signed in the content.
 * And every call to Mention's, Oxy's or Syra's API carries the session's bearer:
 * the clients come from the session (`\.profileClient`, `\.profileOxyClient`,
 * `MentionSession.syraClient`), never a public client a screen builds itself.
 *
 * Rules (each names the files allowed to break it):
 *
 * - `prompt-outside-gate`: `SignedOutPage(` is drawn only by the gate, and
 *   `SignInEmptyState(` only by the gate and `SignedOutPage`.
 * - `second-account`: `OxyAccount(` is built only by the session.
 * - `raw-session-state`: the account's own phase (`account.phase`,
 *   `isSignedIn`, `OxyAccountPhase`) is read only by the session.
 * - `anonymous-client`: `mentionPublicClient(`, `oxyPublicClient(` and
 *   `syraPublicClient(` are called only where the clients are defined or wrapped
 *   (the session, `lib/Core/MentionAPI.bloom`, the environment keys' defaults in
 *   `components/Profile/ProfileSource.bloom`), by the home-screen widgets' public reads (`widgets/`) and in tests; an `HTTPClient` on
 *   Mention's, Oxy's or Syra's base URL is built only in `MentionAPI.bloom`.
 * - `gate-unused`: the gate exists and screens use it (a floor, so deleting the
 *   gate and its callers does not pass as clean).
 *
 * Comments are stripped before matching, so the places that explain a rule never
 * trip it. `test-validate-frontend-session.mjs` mutation-tests every rule.
 */

import { readdir, readFile } from 'node:fs/promises';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { stripComments } from './lib/bloom-source.mjs';

const repositoryRoot = process.env.FRONTEND_SESSION_ROOT
  ? resolve(process.env.FRONTEND_SESSION_ROOT)
  : resolve(dirname(fileURLToPath(import.meta.url)), '..');
const FRONTEND = 'packages/frontend';
const SKIP_DIRS = new Set([
  'node_modules',
  'build',
  'dist',
  '.bloom',
  'public',
  'assets',
  'locales',
]);

const GATE = `${FRONTEND}/components/Home/SessionGate.bloom`;
const SIGNED_OUT_PAGE = `${FRONTEND}/components/Home/SignedOutPage.bloom`;
const SESSION = `${FRONTEND}/state/Session/Session.bloom`;
const SESSION_DIR = `${FRONTEND}/state/Session/`;
const API = `${FRONTEND}/lib/Core/MentionAPI.bloom`;
const PROFILE_SOURCE = `${FRONTEND}/components/Profile/ProfileSource.bloom`;

const MINIMUM_FILES = 200;
const MINIMUM_GATE_CALLERS = 8;

const isTest = (path) => path.endsWith('.test.bloom');
// The home-screen widgets' public reads (Explore's posts, the trends): a widget draws outside the app, from data
// anyone may read, with no session to ask.
const WIDGETS = `${FRONTEND}/widgets/`;

const RULES = [
  {
    id: 'prompt-outside-gate',
    pattern: /\bSignedOutPage\(/g,
    allowed: (path) => path === GATE,
    message: 'SignedOutPage drawn outside SessionGate: route the screen through SessionGate',
  },
  {
    id: 'prompt-outside-gate',
    pattern: /\bSignInEmptyState\(/g,
    allowed: (path) => path === GATE || path === SIGNED_OUT_PAGE,
    message:
      'SignInEmptyState drawn outside the gate: use SessionGate (a page) or SessionGateContent (inside a host)',
  },
  {
    id: 'second-account',
    pattern: /\bOxyAccount\(/g,
    allowed: (path) => path === SESSION,
    message: 'a second OxyAccount: read MentionSession.shared',
  },
  {
    id: 'raw-session-state',
    pattern: /\baccount\.phase\b|\bisSignedIn\b|\bOxyAccountPhase\b/g,
    allowed: (path) => path.startsWith(SESSION_DIR),
    message:
      "the account's raw phase read outside the session: read MentionSession.shared (signedIn, resolving, accountId)",
  },
  {
    id: 'anonymous-client',
    pattern: /\b(?:mention|oxy|syra)PublicClient\(/g,
    allowed: (path) =>
      path === SESSION ||
      path === API ||
      path === PROFILE_SOURCE ||
      path.startsWith(WIDGETS) ||
      isTest(path),
    message:
      "a public client: use the session's (\\.profileClient, \\.profileOxyClient, MentionSession.syraClient)",
  },
  {
    id: 'anonymous-client',
    pattern:
      /HTTPClient\(\s*baseURL:\s*URL\.parse\(\s*(?:mentionAPIBase|oxyAPIBase|syraAPIBase)\b/g,
    allowed: (path) => path === API,
    message:
      "an HTTPClient on Mention's, Oxy's or Syra's API built by hand: use the session's clients",
  },
];

async function bloomFiles(dir) {
  const found = [];
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return found;
  }
  for (const entry of entries) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (!SKIP_DIRS.has(entry.name) && !entry.name.startsWith('.'))
        found.push(...(await bloomFiles(full)));
    } else if (entry.name.endsWith('.bloom')) {
      found.push(full);
    }
  }
  return found;
}

const files = await bloomFiles(join(repositoryRoot, FRONTEND));
const problems = [];
let gateCallers = 0;
let gateDefined = false;

for (const file of files) {
  const path = relative(repositoryRoot, file).split('\\').join('/');
  const source = stripComments(await readFile(file, 'utf8'));
  if (path === GATE) {
    gateDefined = /struct SessionGate\b/.test(source) && /struct SessionGateContent\b/.test(source);
  } else if (/\bSessionGate(?:Content)?\(/.test(source)) {
    gateCallers += 1;
  }
  for (const rule of RULES) {
    if (rule.allowed(path)) continue;
    for (const match of source.matchAll(rule.pattern)) {
      const line = source.slice(0, match.index).split('\n').length;
      problems.push(`${path}:${line}: [${rule.id}] ${rule.message}`);
    }
  }
}

if (files.length < MINIMUM_FILES) {
  problems.push(
    `[vacuity] only ${files.length} .bloom files under ${FRONTEND} (expected at least ${MINIMUM_FILES})`,
  );
}
if (!gateDefined) {
  problems.push(`[gate-unused] ${GATE} must define SessionGate and SessionGateContent`);
}
if (gateCallers < MINIMUM_GATE_CALLERS) {
  problems.push(
    `[gate-unused] only ${gateCallers} files use SessionGate (expected at least ${MINIMUM_GATE_CALLERS})`,
  );
}

if (problems.length > 0) {
  console.error(`validate-frontend-session: ${problems.length} problem(s)`);
  for (const problem of problems) console.error(`  ${problem}`);
  process.exit(1);
}
console.log(
  `validate-frontend-session: ${files.length} files, ${gateCallers} use the session gate, one session`,
);
