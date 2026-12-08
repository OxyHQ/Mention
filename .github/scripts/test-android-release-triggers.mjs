// Mention for Android (`release-native`) reaches Play only when someone dispatches
// android-release.yml; a push to main never uploads it.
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
  triggers.length === 1 && triggers[0] === 'workflow_dispatch',
  `only workflow_dispatch triggers it, found: ${triggers.join(', ')}`,
);

check(!runs('release-native', { event: 'push' }), 'release-native must not run on a push');
check(
  runs('release-native', { event: 'workflow_dispatch' }),
  'release-native runs when dispatched',
);
check(
  Object.keys(workflow.jobs).length === 1,
  `release-native is the only job, found: ${Object.keys(workflow.jobs).join(', ')}`,
);
check(
  workflow.jobs['release-native'].with?.['tag-prefix'] === 'android-native',
  'release-native tags android-native-v<version>',
);
check(
  workflow.jobs['release-native'].with?.['play-track'] !== 'production',
  'release-native never targets production',
);

if (failures > 0) process.exit(1);
console.log('android-release triggers: ok');
