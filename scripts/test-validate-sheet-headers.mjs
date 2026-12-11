#!/usr/bin/env bun

/**
 * Mutation-tests `validate-sheet-headers.mjs`: each `offence` adds one hand-made sheet header to a clean scratch tree and requires the
 * validator to fail naming that file; each `allowed` adds the nearest legitimate look-alike and requires it to stay quiet.
 */

import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const validator = resolve(repositoryRoot, 'scripts/validate-sheet-headers.mjs');
const F = 'packages/frontend';

function cleanTree() {
  const files = {};
  for (let index = 0; index < 40; index += 1)
    files[`${F}/components/Clean/Clean${index}.bloom`] =
      `struct C${index}: View {\n  var body: some View { Text("") }\n}\n`;
  return files;
}

async function runAgainst(extra) {
  const root = await mkdtemp(join(tmpdir(), 'sheet-headers-'));
  try {
    for (const [path, contents] of Object.entries({ ...cleanTree(), ...extra })) {
      const full = join(root, path);
      await mkdir(dirname(full), { recursive: true });
      await writeFile(full, contents);
    }
    const proc = Bun.spawnSync({
      cmd: ['bun', validator],
      cwd: repositoryRoot,
      env: { ...process.env, SHEET_HEADERS_ROOT: root },
      stdout: 'pipe',
      stderr: 'pipe',
    });
    return { exitCode: proc.exitCode, output: `${proc.stdout}${proc.stderr}` };
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

const row = `struct Sheet: View {
  let onClose: () -> Void
  var body: some View {
    VStack {
      HStack(alignment: .center, spacing: .sm) {
        Text("Title").font(.xl).weight(.bold).grow()
        Button(Icon(.close)).shape(.circle).label(String(localized: "common.close", defaultValue: "Close")).onPress { onClose() }
      }
      Text("Body")
    }
  }
}
`;
const cases = [
  {
    name: 'a title row with its own close',
    offence: true,
    path: `${F}/components/Sheets/Sheet.bloom`,
    contents: row,
  },
  {
    name: 'a close whose label is on a line of its own',
    offence: true,
    path: `${F}/components/Sheets/Other.bloom`,
    contents:
      'struct O: View {\n  var body: some View {\n    ZStack {\n      Text("About").weight(.bold)\n      Button(Icon(.close))\n        .style(.subtle)\n        .label(String(localized: "common.close", defaultValue: "Close"))\n        .onPress { }\n    }\n  }\n}\n',
  },
  {
    name: "a panel's close among its toolbar's items",
    offence: false,
    path: `${F}/components/Sheets/Panel.bloom`,
    contents:
      'struct P: View {\n  var body: some View {\n    VStack { Text("Rows") }\n    .topToolbar(TopToolbar("Replies").toolbar {\n      if let close = onClose { Button(Icon(.close)).onPress { close() } }\n    })\n  }\n}\n',
  },
  {
    name: 'a × that removes an attachment (named for what it does)',
    offence: false,
    path: `${F}/components/Sheets/Remove.bloom`,
    contents:
      'struct R: View {\n  var body: some View {\n    HStack {\n      Text("photo.jpg")\n      Button(Icon(.close)).label(String(localized: "compose.remove", defaultValue: "Remove")).onPress { }\n    }\n  }\n}\n',
  },
  {
    name: "a screen's close in its toolbarLeading( … )",
    offence: false,
    path: `${F}/components/Sheets/Leading.bloom`,
    contents:
      'struct L: View {\n  var body: some View {\n    VStack { Text("") }\n    .topToolbar(TopToolbar("New").toolbarLeading(\n      Button(Icon(.close)).label(String(localized: "common.close", defaultValue: "Close")).onPress { }\n    ))\n  }\n}\n',
  },
  {
    name: "a sheet's title drawn as its first row (a view the sheet shows)",
    offence: true,
    path: `${F}/components/Sheets/Titled.bloom`,
    contents:
      'struct Host: View {\n  var body: some View { Text("").sheet(open, { BottomSheet { PayTitled() } }) }\n}\nstruct PayTitled: View {\n  var body: some View {\n    VStack(alignment: .leading, spacing: .lg) {\n      Text("Pay").font(.lg).weight(.semibold)\n      Text("Total")\n    }\n  }\n}\n',
  },
  {
    name: "a sheet's title drawn as its first row (the sheet's own content)",
    offence: true,
    path: `${F}/components/Sheets/Inline.bloom`,
    contents:
      'struct Picker: View {\n  var body: some View {\n    Text("").sheet(open, {\n      BottomSheet {\n        VStack {\n          Text(title).font(.xl).role(.header)\n          Search($q)\n        }\n      }\n    })\n  }\n}\n',
  },
  {
    name: "a section's heading at the text's size, first in a sheet",
    offence: false,
    path: `${F}/components/Sheets/Section.bloom`,
    contents:
      'struct Host2: View {\n  var body: some View { Text("").sheet(open, { BottomSheet { Boosted() } }) }\n}\nstruct Boosted: View {\n  var body: some View {\n    VStack {\n      Text("Boosted by").weight(.semibold).role(.header)\n    }\n    .topToolbar(TopToolbar("Boost"))\n  }\n}\n',
  },
  {
    name: 'a title first in a view no sheet shows',
    offence: false,
    path: `${F}/components/Sheets/Page.bloom`,
    contents:
      'struct Page: View {\n  var body: some View {\n    VStack {\n      Text("Welcome").font(.xl).weight(.bold)\n    }\n  }\n}\n',
  },
  {
    name: 'a close only in a comment',
    offence: false,
    path: `${F}/components/Sheets/Commented.bloom`,
    contents:
      '// Button(Icon(.close)) was the old header\nstruct K: View {\n  var body: some View { Text("") }\n}\n',
  },
  {
    name: 'a sheet that declares its toolbar',
    offence: false,
    path: `${F}/components/Sheets/Toolbar.bloom`,
    contents:
      'struct T: View {\n  var body: some View {\n    VStack { Text("Body") }\n    .topToolbar(TopToolbar("Title"))\n  }\n}\n',
  },
];

let failed = 0;
const clean = await runAgainst({});
if (clean.exitCode !== 0) {
  console.error(`clean tree: expected a pass\n${clean.output}`);
  failed += 1;
}
for (const c of cases) {
  const result = await runAgainst({ [c.path]: c.contents });
  const ok = c.offence
    ? result.exitCode !== 0 && result.output.includes(c.path)
    : result.exitCode === 0;
  if (!ok) {
    console.error(
      `${c.name}: expected ${c.offence ? 'a failure naming the file' : 'a pass'}\n${result.output}`,
    );
    failed += 1;
  }
}
const sparse = await (async () => {
  const root = await mkdtemp(join(tmpdir(), 'sheet-headers-'));
  try {
    const proc = Bun.spawnSync({
      cmd: ['bun', validator],
      cwd: repositoryRoot,
      env: { ...process.env, SHEET_HEADERS_ROOT: root },
      stdout: 'pipe',
      stderr: 'pipe',
    });
    return proc.exitCode;
  } finally {
    await rm(root, { recursive: true, force: true });
  }
})();
if (sparse === 0) {
  console.error('an empty tree: expected the vacuity floor to fail');
  failed += 1;
}
if (failed > 0) process.exit(1);
console.log(`test-validate-sheet-headers: ${cases.length + 2} cases`);
