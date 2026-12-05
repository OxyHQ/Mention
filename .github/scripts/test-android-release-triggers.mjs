// The native Mention (`release-native`) reaches Play only when someone dispatches
// android-release.yml with `app: native`; a push to main never uploads it, and its
// release tags never collide with the React Native app's.
// Run: bun .github/scripts/test-android-release-triggers.mjs

const path = new URL('../workflows/android-release.yml', import.meta.url);
const workflow = Bun.YAML.parse(await Bun.file(path).text());

let failures = 0;
const check = (ok, message) => {
  if (!ok) {
    failures += 1;
    console.error(`FAIL: ${message}`);
  }
};

// Evaluates a job's `if:` for one event. Only the forms this workflow uses are
// accepted (event name, `inputs.app`, string literals, ==, !=, &&, ||, parentheses);
// anything else fails the test rather than being guessed at.
const runs = (job, { event, app }) => {
  const expression = workflow.jobs[job].if;
  if (expression === undefined) return true;
  const grammar = /^(\s|github\.event_name|inputs\.app|'[a-z_-]*'|==|!=|&&|\|\||\(|\))+$/;
  if (typeof expression !== 'string' || !grammar.test(expression)) {
    throw new Error(`${job}'s if: is outside what this test understands: ${expression}`);
  }
  const js = expression
    .replaceAll('github.event_name', JSON.stringify(event))
    .replaceAll('inputs.app', JSON.stringify(app ?? ''))
    .replaceAll('==', '===')
    .replaceAll('!=', '!==');
  return Function(`return (${js});`)();
};

const triggers = Object.keys(workflow.on ?? {});
check(
  triggers.every((name) => name === 'push' || name === 'workflow_dispatch'),
  `only push and workflow_dispatch trigger it, found: ${triggers.join(', ')}`,
);

check(!runs('release-native', { event: 'push' }), 'release-native must not run on a push');
check(
  !runs('release-native', { event: 'workflow_dispatch', app: 'react-native' }),
  'release-native must not run when the React Native app is dispatched',
);
check(
  runs('release-native', { event: 'workflow_dispatch', app: 'native' }),
  'release-native runs when dispatched with app: native',
);
check(runs('release', { event: 'push' }), 'release (React Native) still runs on a push');
check(
  !runs('release', { event: 'workflow_dispatch', app: 'native' }),
  'release (React Native) does not run when the native app is dispatched',
);

const prefix = (job) => workflow.jobs[job].with?.['tag-prefix'] ?? 'android';
check(
  prefix('release-native') === 'android-native',
  'release-native tags android-native-v<version>',
);
check(prefix('release') !== prefix('release-native'), 'the two apps never share a release tag');
check(
  workflow.jobs['release-native'].with?.['play-track'] !== 'production',
  'release-native never targets production',
);

if (failures > 0) process.exit(1);
console.log('android-release triggers: ok');
