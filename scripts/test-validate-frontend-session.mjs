#!/usr/bin/env bun

/**
 * Mutation-tests `validate-frontend-session.mjs`: each `offence` adds exactly one
 * violation to a clean scratch tree and requires the validator to fail naming
 * that rule; each `allowed` case adds the nearest legitimate look-alike and
 * requires it to stay quiet.
 */

import { spawnSync } from 'node:child_process';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const validator = resolve(repositoryRoot, 'scripts/validate-frontend-session.mjs');
const F = 'packages/frontend';

function cleanTree() {
  const files = {};
  for (let index = 0; index < 210; index += 1) {
    files[`${F}/components/Filler/File${index}.bloom`] = `let value${index} = ${index}\n`;
  }
  for (let index = 0; index < 8; index += 1) {
    files[`${F}/app/screen${index}.bloom`] =
      'struct S: View {\n  var body: some View { SessionGate(title: "T", label: "L") { Text("x") } }\n}\n';
  }
  files[`${F}/components/Home/SessionGate.bloom`] =
    'public struct SessionGate: View {\n  var body: some View { SignedOutPage(title: t) }\n}\n' +
    'public struct SessionGateContent: View {\n  var body: some View { SignInEmptyState(label: l) }\n}\n';
  files[`${F}/components/Home/SignedOutPage.bloom`] =
    'public struct SignedOutPage: View {\n  var body: some View { SignInEmptyState(label: l) }\n}\n';
  files[`${F}/state/Session/Session.bloom`] =
    'let account = OxyAccount(clientId: id)\nvar x: Bool { account.isSignedIn || account.phase == OxyAccountPhase.resolving }\n' +
    'func c() -> HTTPClient { account.client(mentionPublicClient(language: "")) }\n';
  files[`${F}/lib/Core/MentionAPI.bloom`] =
    'func mentionPublicClient(language: String) -> HTTPClient { HTTPClient(baseURL: URL.parse(mentionAPIBase) ?? fatal("x")) }\n';
  files[`${F}/components/Profile/ProfileSource.bloom`] =
    'let k = EnvironmentKey(default: mentionPublicClient(language: ""))\n';
  return files;
}

async function runAgainst(extra, remove = []) {
  const root = await mkdtemp(join(tmpdir(), 'frontend-session-'));
  try {
    const files = { ...cleanTree(), ...extra };
    for (const path of remove) delete files[path];
    for (const [path, contents] of Object.entries(files)) {
      const full = join(root, path);
      await mkdir(dirname(full), { recursive: true });
      await writeFile(full, contents);
    }
    const result = spawnSync(process.execPath, [validator], {
      env: { ...process.env, FRONTEND_SESSION_ROOT: root },
      encoding: 'utf8',
    });
    return { status: result.status, output: `${result.stdout}${result.stderr}` };
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

const offences = [
  [
    'prompt-outside-gate',
    {
      [`${F}/app/lists.bloom`]:
        'struct Lists: View {\n  var body: some View { SignedOutPage(title: "Lists") }\n}\n',
    },
  ],
  [
    'prompt-outside-gate',
    {
      [`${F}/components/Home/ActivityScreen.bloom`]:
        'var body: some View { SignInEmptyState(label: "x") }\n',
    },
  ],
  ['second-account', { [`${F}/components/X/X.bloom`]: 'let other = OxyAccount(clientId: "y")\n' }],
  [
    'raw-session-state',
    { [`${F}/components/X/X.bloom`]: 'if MentionSession.shared.account.phase == .resolving {}\n' },
  ],
  [
    'raw-session-state',
    { [`${F}/components/X/X.bloom`]: 'let s = MentionSession.shared.account.isSignedIn\n' },
  ],
  [
    'anonymous-client',
    {
      [`${F}/components/Search/S.bloom`]:
        'let c = mentionPublicClient(language: locale.identifier)\n',
    },
  ],
  [
    'anonymous-client',
    { [`${F}/components/Shell/W.bloom`]: 'let c = oxyPublicClient(language: "")\n' },
  ],
  [
    'anonymous-client',
    { [`${F}/components/Live/L.bloom`]: 'let c = syraPublicClient(language: "")\n' },
  ],
  [
    'anonymous-client',
    {
      [`${F}/components/X/X.bloom`]:
        'let c = HTTPClient(baseURL: URL.parse(oxyAPIBase) ?? fatal("x"))\n',
    },
  ],
  ['gate-unused', {}, Array.from({ length: 8 }, (_, index) => `${F}/app/screen${index}.bloom`)],
  ['gate-unused', {}, [`${F}/components/Home/SessionGate.bloom`]],
  [
    'vacuity',
    {},
    Array.from({ length: 210 }, (_, index) => `${F}/components/Filler/File${index}.bloom`),
  ],
];

const allowed = [
  [
    'a comment naming the prompt',
    { [`${F}/app/x.bloom`]: '// never draw SignedOutPage( here; use SessionGate\nlet a = 1\n' },
  ],
  [
    'a URL in a string beside code',
    { [`${F}/app/x.bloom`]: 'let u = "https://mention.org" // SignInEmptyState(\n' },
  ],
  [
    'the session read',
    {
      [`${F}/app/x.bloom`]:
        'if MentionSession.shared.signedIn && !MentionSession.shared.resolving {}\n',
    },
  ],
  [
    'a test with a public client',
    { [`${F}/components/S/S.test.bloom`]: 'let c = mentionPublicClient(language: "")\n' },
  ],
  [
    'a third-party client',
    {
      [`${F}/components/Post/P.bloom`]:
        'let c = HTTPClient(baseURL: URL.parse(homiioAPI) ?? fatal("x"))\n',
    },
  ],
];

let failures = 0;
const clean = await runAgainst({});
if (clean.status !== 0) {
  failures += 1;
  console.error(`clean tree failed:\n${clean.output}`);
}
for (const [rule, extra, remove] of offences) {
  const result = await runAgainst(extra, remove);
  if (result.status === 0 || !result.output.includes(`[${rule}]`)) {
    failures += 1;
    console.error(`offence for [${rule}] not caught:\n${result.output}`);
  }
}
for (const [name, extra] of allowed) {
  const result = await runAgainst(extra);
  if (result.status !== 0) {
    failures += 1;
    console.error(`allowed case "${name}" flagged:\n${result.output}`);
  }
}
if (failures > 0) {
  console.error(`test-validate-frontend-session: ${failures} failure(s)`);
  process.exit(1);
}
console.log(
  `test-validate-frontend-session: ${offences.length} offences caught, ${allowed.length} look-alikes allowed`,
);
