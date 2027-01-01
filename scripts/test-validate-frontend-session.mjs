#!/usr/bin/env bun
/** Exercise the same source scanner CI uses, without touching the checkout. */
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const validator = fileURLToPath(new URL('./validate-frontend-session.mjs', import.meta.url));
const root = await mkdtemp(join(tmpdir(), 'mention-session-'));
const directory = join(root, 'packages/frontend');

async function put(path, code) {
  const file = join(directory, path);
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, code);
}

function run() {
  const result = spawnSync(process.execPath, [validator], {
    env: { ...process.env, FRONTEND_SESSION_ROOT: root },
    encoding: 'utf8',
  });
  if (result.error) throw result.error;
  return result;
}

const screen = `import { useAuth as session, OxyAuthPrompt as Login } from '@oxy.so/services/ui/client';
function Screen(){
  const {isPrivateApiPending: pending, canUsePrivateApi: ready} = session();
  const empty = () => {
    if (pending) return <Skeleton/>;
    if (!ready) return <Login/>;
    return <Empty/>;
  };
  return <List renderEmpty={empty}/>;
}`;
const caller = `import { SignInRequired } from '@/components/common/SignInRequired';
export const Screen = () => <SignInRequired><Content/></SignInRequired>`;
const service =
  "import { OxyServices as Oxy } from '@oxy.so/core'; export const oxyServices = new Oxy({});";
const provider =
  "import { OxyProvider as Root } from '@oxy.so/services/ui/client'; const tree = <Root oxyServices={oxyServices}/>";
const api =
  "import {create as client} from 'axios'; const publicClient = client({}); const api = oxyServices.createLinkedClient({});";
const invalid = [
  ['second-account', service],
  ['second-account', provider],
  ['second-account', "import * as Core from '@oxy.so/core'; new Core.OxyServices()"],
  ['raw-session-state', 'const user = account.getSession()'],
  ['raw-session-state', 'const ok = sdk?.isAuthenticated()'],
  ['anonymous-client', "import fetcher from 'axios'; fetcher.create({})"],
  ['anonymous-client', "import { create as http } from 'axios'; http({})"],
  ['anonymous-client', "fetch('https://api.mention.org/feed')"],
  ['anonymous-client', `fetch(\`\${API_URL}/private\`)`],
  ['prompt-outside-gate', screen.replace('if (pending)', 'if (false)')],
  ['prompt-outside-gate', screen.replace('!ready', '!isAuthenticated')],
  ['prompt-outside-gate', screen.replace('if (!ready)', '// if (!ready)\n')],
  [
    'prompt-outside-gate',
    screen.replace(
      'if (pending) return <Skeleton/>;',
      'const f = () => { if (pending) return <Skeleton/>; };',
    ),
  ],
  ['prompt-outside-gate', screen.replace('@oxy.so/services/ui/client', './fake')],
];

try {
  await put('lib/oxyServices.ts', service);
  await put('components/providers/AppProviders.tsx', provider);
  await put('components/common/SignInRequired.tsx', screen);
  await put('utils/api.ts', api);
  await put(
    'valid.ts',
    `// account.getSession()
    const s = 'new OxyServices()';
    const draft = getSession => getSession();
    fetch('https://api.mention.org.example.com/');`,
  );
  await put('__tests__/fake.tsx', service);
  await put('__mocks__/fake.tsx', provider);
  const small = run();
  assert.equal(small.status, 1);
  assert.match(small.stderr, /\[vacuity\]/);
  assert.match(small.stderr, /\[gate-unused\]/);

  await Promise.all(
    Array.from({ length: 200 }, (_, i) => put(`screen-${i}.tsx`, i < 8 ? caller : 'export {};')),
  );
  const ok = run();
  assert.equal(ok.status, 0, ok.stderr);

  await Promise.all(invalid.map(([, code], i) => put(`error-${i}.tsx`, code)));
  await put(
    'components/providers/AppProviders.tsx',
    provider.replace('={oxyServices}', '={other}'),
  );
  await put('components/common/SignInRequired.tsx', 'export const SignInRequired = () => null;');
  await put('utils/api.ts', 'const api = {};');
  const bad = run();
  assert.equal(bad.status, 1, bad.stderr);
  for (const [i, [rule]] of invalid.entries()) {
    assert.ok(bad.stderr.includes(`[${rule}] error-${i}.tsx:`), bad.stderr);
  }
  assert.match(bad.stderr, /second-account\] components\/providers\/AppProviders/);
  assert.match(bad.stderr, /anonymous-client\] Mention API/);
  assert.match(bad.stderr, /\[gate-unused\]/);
  console.log(
    `test-validate-frontend-session: ${invalid.length} invalid uses caught, owner checks and coverage floors passed`,
  );
} finally {
  await rm(root, { recursive: true, force: true });
}
