#!/usr/bin/env bun

/**
 * Mutation-tests `validate-bloom-literals.mjs`: each `offence` writes one
 * literal user-facing string into a view and requires the validator to fail
 * naming it; each `allowed` case writes the nearest legitimate look-alike.
 */

import { spawnSync } from 'node:child_process';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const validator = resolve(repositoryRoot, 'scripts/validate-bloom-literals.mjs');
const F = 'packages/frontend';
const X = `${F}/components/X/X.bloom`;
const view = (body) => `struct X: View {\n  var body: some View {\n${body}\n  }\n}\n`;
const localized = 'String(localized: "x.save", defaultValue: "Save")';

function cleanTree() {
  return {
    [`${F}/app/index.bloom`]: view(`    Text(${localized})`),
    'scripts/bloom-literals-known.json': '{ "files": {} }\n',
  };
}

async function runAgainst(extra) {
  const root = await mkdtemp(join(tmpdir(), 'bloom-literals-'));
  try {
    const files = { ...cleanTree(), ...extra };
    for (const [path, contents] of Object.entries(files)) {
      const full = join(root, path);
      await mkdir(dirname(full), { recursive: true });
      await writeFile(full, contents);
    }
    const result = spawnSync(process.execPath, [validator], {
      env: { ...process.env, BLOOM_LITERALS_ROOT: root, BLOOM_LITERALS_FIXTURE_FLOORS: '1' },
      encoding: 'utf8',
    });
    return { status: result.status, output: `${result.stdout}${result.stderr}` };
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

const offences = [
  ['Save', { [X]: view('    Text("Save")') }],
  ['Done', { [X]: view('    Button("Done").onPress { close() }') }],
  ['Nothing here', { [X]: view('    EmptyState("Nothing here")') }],
  ['Search people', { [X]: view('    TextField(text: $q).placeholder("Search people")') }],
  ['More options', { [X]: view('    Icon(.more).label("More options")') }],
  ['Saved', { [X]: 'func save() {\n  toast.success("Saved")\n}\n' }],
  ['Delete pack?', { [X]: 'func ask() {\n  confirm(title: "Delete pack?", message: m)\n}\n' }],
  ['Home', { [X]: 'let tab = Tab(route: Route.home, title: "Home", icon: "home")\n' }],
  ['Off', { [X]: view('    Text(on ? String(localized: "x.on", defaultValue: "On") : "Off")') }],
  ['\\(n) in room', { [X]: view('    Text("\\(n) in room")') }],
  ['ended', { [X]: view('    Text("ended")') }],
  ['Leave', { [X]: view('    LiveControl(icon: .exit, label: "Leave")') }],
];

const allowed = [
  ['a localized string', { [X]: view(`    Text(${localized}).label(${localized})`) }],
  ['a comment', { [X]: view('    // Text("Save")\n    Text(title)') }],
  [
    'a tag compared in a ternary',
    { [X]: view(`    Text(mode == "video" ? ${localized} : title)`) },
  ],
  ['a nested call', { [X]: view('    Text(formatDate(date, "HH:mm"))') }],
  ['a symbol', { [X]: view('    Text("\\u{00B7}")\n    Text(" · ")') }],
  ['an interpolation only', { [X]: view('    Text("\\(count)")\n    Text("@\\(handle)")') }],
  ['a brand name', { [X]: view('    Text("Mention")') }],
  ['a log line', { [X]: 'func f() {\n  print("BLOOM_NATIVE ready")\n}\n' }],
  ['a closure inside a call', { [X]: view('    Button(title) { route("Escape") }') }],
  [
    'a key handed to a view',
    { [X]: 'let tab = ExploreTab(id: "all", label: "explore.tabs.all")\n' },
  ],
  ['an exempt file', { [`${F}/lib/Core/ContentLanguages.bloom`]: view('    Text("English")') }],
  [
    'a declared literal',
    {
      [X]: view('    Text("Later")'),
      'scripts/bloom-literals-known.json': '{ "files": { "components/X/X.bloom": ["Later"] } }\n',
    },
  ],
];

let failures = 0;
const clean = await runAgainst({});
if (clean.status !== 0) {
  failures += 1;
  console.error(`clean tree failed:\n${clean.output}`);
}
for (const [name, extra] of offences) {
  const result = await runAgainst(extra);
  if (result.status === 0 || !result.output.includes(`"${name}"`)) {
    failures += 1;
    console.error(`offence "${name}" not caught:\n${result.output}`);
  }
}
for (const [name, extra] of allowed) {
  const result = await runAgainst(extra);
  if (result.status !== 0) {
    failures += 1;
    console.error(`allowed case "${name}" flagged:\n${result.output}`);
  }
}
// A declared literal that is gone must be deleted from the list.
const stale = await runAgainst({
  'scripts/bloom-literals-known.json': '{ "files": { "components/X/X.bloom": ["Later"] } }\n',
});
if (stale.status === 0 || !stale.output.includes('delete the line')) {
  failures += 1;
  console.error(`a stale declared literal was not reported:\n${stale.output}`);
}
if (failures > 0) {
  console.error(`test-validate-bloom-literals: ${failures} failure(s)`);
  process.exit(1);
}
console.log(
  `test-validate-bloom-literals: ${offences.length} offences caught, ${allowed.length} look-alikes allowed`,
);
