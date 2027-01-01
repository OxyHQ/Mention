#!/usr/bin/env bun

/** Exercise the actual CLI against throwaway Expo apps. The profile route is
 * deliberately present: an unknown top-level route must not pass as a person. */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const validator = fileURLToPath(new URL('./validate-frontend-links.mjs', import.meta.url));
const screen = 'export default function Page() { return null; }';
const screens = [
  '_layout.tsx',
  '+not-found.tsx',
  '(app)/index.tsx',
  '(app)/(tabs)/activity.tsx',
  '(app)/lists/index.tsx',
  '(app)/lists/[id].tsx',
  '(app)/lists/[id]/edit.tsx',
  '(app)/settings/[[page]].tsx',
  '(app)/[username]/index.tsx',
  '(app)/[username]/(connections)/followers.tsx',
  '(app)/clips/[...target].tsx',
  '(app)/watch/[id]/[mediaIndex].tsx',
  '(app)/watch/films.web.tsx',
  '(app)/chat/ch/[handle].tsx',
  '(app)/chat/index.tsx',
  '(app)/mail/[id].native.tsx',
  '(app)/ignored.spec.tsx',
  '(app)/__tests__/fixture.tsx',
  '(app)/stale.bloom',
  ...Array.from({ length: 40 }, (_, i) => `(app)/place${i}.tsx`),
];
const links = Array.from({ length: 30 }, (_, i) => `router.push('/place${i}');`);
const legitimate = [
  "router.push('/lists?tab=mine#top');",
  `router.navigate(\`/lists/\${encodeURIComponent(id)}/edit\`);`,
  "const modal = () => requestSettings('/settings/privacy/blocked');",
  "const Edit = () => requestSettings('/edit-profile');",
  "router.replace('/settings');",
  "router.push('/settings/notifications');",
  "router.push('/(app)/(tabs)/activity');",
  "router.push('/%40alice/followers');",
  "router.push('/[username]/followers');",
  "router.push('/clips/post/0?t=23');",
  "router.push('/mail/id');",
  `const about = <Link href={\`/@\${handle}/\${page}\`} />;`,
  'const channel = <Redirect href={{ pathname: "/chat/ch/[handle]", params: { handle } }} />;',
  "const item = { href: user ? '/chat' : '/watch/films' };",
  "const url = '/lists/' + encodeURIComponent(id) + '/edit'; router.push(url);",
  "const watch = () => ({pathname: '/watch/[id]/[mediaIndex]' as const});",
  'const next = <Link href="https://example.test/news" />;',
  'const asset = <a href="//cdn.example.test/icon.png" />;',
  `const path = (id: string) => \`/posts/\${id}/event\`; client.get('/memberships');`,
  "const data = { path: '/api/suggest' }; queue.push('/job');",
  "title.replace('/missing', '/another');",
  "// router.push('/memberships')",
  '/* <Redirect href="/bad" /> */',
  'const message = "router.push(\'/invalid\')";',
];
const offences = [
  ['/memberships', "router.push('/memberships');"],
  ['/lists/:dynamic/members', `router.replace(\`/lists/\${id}/members\`);`],
  ['/feeds/:dynamic', `function feedAddress(id: string) { return \`/feeds/\${id}\`; }`],
  ['/corrections', "onPlace('/corrections');"],
  ['/bad-link', 'const link = <Link href="/bad-link" />;'],
  ['/bad-redirect', 'const redir = <Redirect href={active ? "/lists" : "/bad-redirect"} />;'],
  ['/lost/[id]', "const href = { pathname: '/lost/[id]' as const, params: { id } };"],
  ['/lists/[slug]', "router.push({ pathname: '/lists/[slug]', params: { slug } });"],
  ['/missing-var', "const address = '/missing-var' as const; router.push(address);"],
  ['/alias', "const nav = useRouter(); nav.dismissTo('/alias');"],
  ['/destructured', "const { push: go } = useRouter(); go('/destructured');"],
  ['/missing-prop', "const row = { href: '/missing-prop' };"],
  ['/settings/privacy/missing', "requestSettings('/settings/privacy/missing');"],
  ['/settings/privacy/blocked', "router.push('/settings/privacy/blocked');"],
  ['/wrong/:dynamic', "const make = (): Href => '/wrong/' + id;"],
  ['/ignored', "router.navigate('/ignored');"],
  ['/fixture', "router.prefetch('/fixture');"],
  ['/stale', "router.push('/stale');"],
  ['/(wrong)/activity', "router.push('/(wrong)/activity');"],
  ['/_layout', "router.push('/_layout');"],
  ['/+not-found', "router.push('/+not-found');"],
];

const root = await mkdtemp(join(tmpdir(), 'frontend-links-'));
async function write(file, content) {
  const target = join(root, 'packages/frontend', file);
  await mkdir(dirname(target), { recursive: true });
  await writeFile(target, content);
}
function run() {
  const result = spawnSync(process.execPath, [validator], {
    env: { ...process.env, FRONTEND_LINKS_ROOT: root },
    encoding: 'utf8',
  });
  if (result.error) throw result.error;
  return { status: result.status, output: `${result.stdout}${result.stderr}` };
}

try {
  await Promise.all(screens.map((file) => write(`app/${file}`, screen)));
  await write(
    'components/settings/settingsRoutes.ts',
    "export const SETTINGS_PAGE_IDS = ['account', 'edit-profile', 'privacy/blocked'] as const;",
  );
  await write('components/__tests__/bad.test.tsx', "router.push('/test-only');");
  await write('components/Links.tsx', [...links, ...legitimate].join('\n'));
  const clean = run();
  assert.equal(clean.status, 0, clean.output);

  await write('components/Broken.tsx', offences.map(([, source]) => source).join('\n'));
  const broken = run();
  assert.equal(broken.status, 1, broken.output);
  for (const [index, [address]] of offences.entries()) {
    assert.ok(
      broken.output.includes(`components/Broken.tsx:${index + 1}: "${address}"`),
      broken.output,
    );
  }
  await rm(join(root, 'packages/frontend/components/Broken.tsx'));
  await rm(join(root, 'packages/frontend/app/(app)/lists/index.tsx'));
  const missing = run();
  assert.equal(missing.status, 1, missing.output);
  assert.match(missing.output, /"\/lists\?tab=mine#top"/);

  await rm(join(root, 'packages/frontend/app'), { recursive: true });
  await write('components/Links.tsx', '// no navigation');
  const empty = run();
  assert.equal(empty.status, 1, empty.output);
  assert.match(empty.output, /only 0 file routes/);
  assert.match(empty.output, /only 0 links read/);
  console.log(
    `test-validate-frontend-links: ${offences.length} bad links and a deleted screen caught, ${legitimate.length} valid cases passed`,
  );
} finally {
  await rm(root, { recursive: true, force: true });
}
