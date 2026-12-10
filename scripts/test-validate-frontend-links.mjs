#!/usr/bin/env bun

/**
 * Mutation-tests `validate-frontend-links.mjs`: each `offence` adds one link to
 * an address no file route serves and requires the validator to fail naming it;
 * each `allowed` case adds the nearest legitimate look-alike.
 */

import { spawnSync } from 'node:child_process';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const validator = resolve(repositoryRoot, 'scripts/validate-frontend-links.mjs');
const F = 'packages/frontend';
const screen = 'struct S: View {\n  var body: some View { Text("") }\n}\n';

function cleanTree() {
  const files = {
    [`${F}/app/_layout.web.bloom`]: screen,
    [`${F}/app/index.bloom`]: screen,
    [`${F}/app/lists/index.bloom`]: screen,
    [`${F}/app/lists/[id].bloom`]: screen,
    [`${F}/app/lists/[id]/edit.bloom`]: screen,
    [`${F}/app/settings/[[page]].bloom`]: screen,
    [`${F}/app/@[username]/(tabs)/_tabs.bloom`]: screen,
    [`${F}/app/@[username]/(tabs)/index.bloom`]: screen,
    [`${F}/app/@[username]/(connections)/followers.bloom`]: screen,
  };
  for (let index = 0; index < 40; index += 1) files[`${F}/app/place${index}.bloom`] = screen;
  const links = [];
  for (let index = 0; index < 30; index += 1)
    links.push(`  Button("").onPress { push(href: "/place${index}") }`);
  links.push('  Button("").onPress { push(href: "/lists/\\(percentEncoded(id))/edit") }');
  links.push('  Button("").onPress { push(href: "/@\\(handle)/\\(page)") }');
  links.push('  Button("").onPress { replace(href: "/settings") }');
  links.push('  Button("").onPress { push(href: "/lists") }');
  files[`${F}/components/Links/Links.bloom`] = `struct L: View {\n${links.join('\n')}\n}\n`;
  return files;
}

async function runAgainst(extra, remove = []) {
  const root = await mkdtemp(join(tmpdir(), 'frontend-links-'));
  try {
    const files = { ...cleanTree(), ...extra };
    for (const path of remove) delete files[path];
    for (const [path, contents] of Object.entries(files)) {
      const full = join(root, path);
      await mkdir(dirname(full), { recursive: true });
      await writeFile(full, contents);
    }
    const result = spawnSync(process.execPath, [validator], {
      env: { ...process.env, FRONTEND_LINKS_ROOT: root },
      encoding: 'utf8',
    });
    return { status: result.status, output: `${result.stdout}${result.stderr}` };
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

const offences = [
  ['/memberships', { [`${F}/components/X/X.bloom`]: 'let a = { push(href: "/memberships") }\n' }],
  [
    '/lists/\\(id)/members',
    { [`${F}/components/X/X.bloom`]: 'let a = { push(href: "/lists/\\(id)/members") }\n' },
  ],
  [
    '/feeds/\\(id)',
    {
      [`${F}/components/X/X.bloom`]:
        'func feedAddress(_ id: String) -> String {\n  return "/feeds/\\(id)"\n}\n',
    },
  ],
  ['/corrections', { [`${F}/components/X/X.bloom`]: 'let a = { onPlace("/corrections") }\n' }],
  ['/lists', {}, [`${F}/app/lists/index.bloom`]],
];

const allowed = [
  [
    'an API request path',
    {
      [`${F}/components/X/X.bloom`]:
        'let r = Request(method: .get, path: "/lists/resolve")\nlet q = client.get("/memberships")\n',
    },
  ],
  [
    'a comment',
    { [`${F}/components/X/X.bloom`]: '// push(href: "/memberships") once it exists\nlet a = 1\n' },
  ],
  [
    'a query string',
    { [`${F}/components/X/X.bloom`]: 'let a = { push(href: "/lists?tab=mine") }\n' },
  ],
  [
    'an optional segment left out',
    { [`${F}/components/X/X.bloom`]: 'let a = { push(href: "/settings") }\n' },
  ],
];

let failures = 0;
const clean = await runAgainst({});
if (clean.status !== 0) {
  failures += 1;
  console.error(`clean tree failed:\n${clean.output}`);
}
for (const [name, extra, remove] of offences) {
  const result = await runAgainst(extra, remove);
  if (
    result.status === 0 ||
    (!result.output.includes(`"${name}`) && !result.output.includes(name))
  ) {
    failures += 1;
    console.error(`offence ${name} not caught:\n${result.output}`);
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
  console.error(`test-validate-frontend-links: ${failures} failure(s)`);
  process.exit(1);
}
console.log(
  `test-validate-frontend-links: ${offences.length} offences caught, ${allowed.length} look-alikes allowed`,
);
