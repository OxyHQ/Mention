#!/usr/bin/env bun

/**
 * Mutation-tests `validate-bloom-colours.mjs`.
 *
 * Each `offence` adds one view that writes a colour to an otherwise clean scratch app and requires the
 * validator to fail naming that file; each `allowed` case adds the nearest legitimate look-alike (an app
 * colour token, an illustration's art, a shadow, a comment, a colour read from data) and requires it to
 * stay quiet. A tree under the vacuity floor must fail too.
 */

import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const validator = resolve(repositoryRoot, 'scripts/validate-bloom-colours.mjs');
const FLOOR = 20;

function cleanTree() {
  const files = {};
  for (let index = 0; index < FLOOR; index += 1) {
    files[`packages/frontend/components/Clean/View${index}.bloom`] =
      `struct View${index}: View {\n  var body: some View { Text("x").foregroundStyle(.foreground).background(.surface) }\n}\n`;
  }
  return files;
}

async function runAgainst(files) {
  const root = await mkdtemp(join(tmpdir(), 'bloom-colours-'));
  try {
    for (const [path, contents] of Object.entries(files)) {
      const full = join(root, path);
      await mkdir(dirname(full), { recursive: true });
      await writeFile(full, contents);
    }
    const proc = Bun.spawnSync({
      cmd: ['bun', validator],
      cwd: repositoryRoot,
      env: { ...process.env, BLOOM_COLOURS_ROOT: root, BLOOM_COLOURS_MINIMUM_FILES: String(FLOOR) },
      stdout: 'pipe',
      stderr: 'pipe',
    });
    return { exitCode: proc.exitCode, output: `${proc.stdout}${proc.stderr}` };
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

const view = (body) => `struct Probe: View {\n  var body: some View {\n    ${body}\n  }\n}\n`;
const PROBE = 'packages/frontend/components/Probe/Probe.bloom';
const offence = (name, contents, path = PROBE) => ({
  name,
  offending: path,
  extra: { [path]: contents },
});
const allowed = (name, contents, path = PROBE) => ({
  name,
  offending: null,
  extra: { [path]: contents },
});

const cases = [
  offence('a hex colour', view('Text("x").foregroundStyle(Color(hex: "#0095F6"))')),
  offence(
    'a light/dark pair of hexes',
    view(
      'Icon(.check).foregroundStyle(Color(light: Color(hex: "#9b6b00"), dark: Color(hex: "#e5b544")))',
    ),
  ),
  offence(
    'a mix toward a hex',
    view('Icon(.check).foregroundStyle(Color(mix: .muted, with: Color(hex: "#09f"), by: 0.5))'),
  ),
  offence('channels', view('Text("x").foregroundStyle(Color(red: 0.5, green: 0.4, blue: 0.9))')),
  offence('a CSS colour string', view('Text("x").border("rgba(0, 0, 0, 0.1)")')),
  offence('a hex constant', 'let brand = "#1877f2"\n'),
  offence(
    'in an app file of another folder',
    view('Text("x").foregroundStyle(Color(hex: "#123456"))'),
    'packages/frontend/app/probe.bloom',
  ),
  allowed('an app colour token', 'private let t = defineTokens({ color: { live: "#FF4458" } })\n'),
  allowed(
    'a multi-line token set',
    'private let t = defineTokens(\n  {\n    color: { live: "#FF4458" },\n    space: { dot: 6 },\n  },\n)\n',
  ),
  allowed(
    'an illustration colour',
    view('Shape(fill: .solid(IllustrationColor(hex: "#fab59d", role: .surface, strength: 55)))'),
  ),
  allowed(
    'a text shadow',
    view('Text("x").foregroundStyle(.white).textShadow("0 1px 3px rgb(0 0 0 / 0.8)")'),
  ),
  allowed(
    'a comment quoting a colour',
    `// #191919 over the page's black\n/// the original's rgba(0, 0, 0, 0.3)\n${view('Text("x")')}`,
  ),
  allowed('a colour read from data', view('Text("x").background(Color(hex: draft.color))')),
  allowed(
    'a test file',
    view('Text("x").foregroundStyle(Color(hex: "#000000"))'),
    'packages/frontend/components/Probe/Probe.test.bloom',
  ),
  allowed(
    'a data file',
    'public let STORY_TEXT_COLORS = ["#6d28d9"]\n',
    'packages/frontend/components/StoryMaker/StoryDraft.bloom',
  ),
  allowed('a hashtag', view('Text("#mention").foregroundStyle(.primary)')),
];

let failed = 0;
const clean = await runAgainst(cleanTree());
if (clean.exitCode !== 0) {
  console.error(`FAIL clean tree: ${clean.output}`);
  failed += 1;
}
const sparse = await runAgainst({ 'packages/frontend/components/One.bloom': view('Text("x")') });
if (sparse.exitCode === 0) {
  console.error('FAIL a tree under the floor passed: the vacuity floor is gone');
  failed += 1;
}
for (const c of cases) {
  const result = await runAgainst({ ...cleanTree(), ...c.extra });
  const ok = c.offending
    ? result.exitCode !== 0 && result.output.includes(c.offending)
    : result.exitCode === 0;
  if (!ok) {
    console.error(`FAIL ${c.offending ? 'missed' : 'flagged'}: ${c.name}\n${result.output}`);
    failed += 1;
  }
}
if (failed > 0) process.exit(1);
console.log(`test-validate-bloom-colours: ${cases.length + 2} cases hold.`);
