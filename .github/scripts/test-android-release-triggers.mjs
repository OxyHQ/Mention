// Mention for Android (`release-native`) releases itself to Play's beta track: on a push to main that touches the app, a daily
// cron and a dispatch, only when the plan says so, one at a time, never to production, and a failure opens an issue. Its TV
// bundle (`release-tv`) follows each phone release at the same version, on the beta track's TV form factor, once enabled.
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

const on = workflow.on ?? {};
check(
  JSON.stringify(Object.keys(on).sort()) ===
    JSON.stringify(['push', 'schedule', 'workflow_dispatch']),
  `push, schedule and workflow_dispatch trigger it, found: ${Object.keys(on).join(', ')}`,
);
check(
  JSON.stringify(on.push?.branches) === JSON.stringify(['main']),
  'a push triggers it only on main',
);
check(
  Array.isArray(on.push?.paths) && on.push.paths.includes('packages/frontend/**'),
  "a push triggers it only when it touches the app's paths",
);
check(on.schedule?.length === 1, 'one daily cron, the fallback for repositories beside the app');
check(
  JSON.stringify(on.workflow_dispatch?.inputs?.['native-track']?.options) ===
    JSON.stringify(['beta', 'none']),
  'a dispatch chooses beta or none, never production',
);

check(
  workflow.concurrency?.group && workflow.concurrency['cancel-in-progress'] === false,
  'one release at a time, never cancelling a running one',
);

// A workflow expression, `${{ … }}`.
const expression = (inner) => `$${'{{'} ${inner} }}`;

const jobs = workflow.jobs ?? {};
check(
  JSON.stringify(Object.keys(jobs)) ===
    JSON.stringify(['plan', 'release-native', 'release-tv', 'report']),
  `plan, release-native, release-tv and report, found: ${Object.keys(jobs).join(', ')}`,
);
const release = jobs['release-native'] ?? {};
check(
  release.if === "needs.plan.outputs.release == 'true'",
  'release-native runs only when the plan says so',
);
check(
  release.uses === 'OxyHQ/oxy/.github/workflows/android-release.yml@main',
  "release-native is oxy's workflow at main",
);
check(
  release.with?.['tag-prefix'] === 'android-native',
  'release-native tags android-native-v<version>',
);
check(
  release.with?.['play-track'] === expression("inputs.native-track || 'beta'"),
  'release-native goes to beta',
);
check(
  !JSON.stringify(release.with ?? {}).includes('production'),
  'release-native never names production',
);
check(
  release.with?.version === expression('needs.plan.outputs.version'),
  "the version is the plan's, never a manual bump",
);
check(
  release.with?.['release-notes'] === expression('needs.plan.outputs.notes'),
  "What's new is the plan's",
);
const tv = jobs['release-tv'] ?? {};
check(
  JSON.stringify(tv.needs) === JSON.stringify(['plan', 'release-native']) &&
    tv.if === "needs.plan.outputs.release == 'true' && vars.ANDROID_TV_RELEASE == 'true'",
  'release-tv follows the phone release, once ANDROID_TV_RELEASE is enabled',
);
check(
  tv.uses === release.uses && tv.with?.tv === true && tv.with?.['tag-prefix'] === 'android-tv',
  "release-tv is oxy's workflow with tv, tagged android-tv-v<version>",
);
check(
  tv.with?.version === release.with?.version &&
    tv.with?.['play-track'] === release.with?.['play-track'] &&
    tv.with?.['expect-package'] === release.with?.['expect-package'],
  "release-tv is the phone's version and track, of the same package",
);
check(
  jobs.plan?.steps?.some((step) => step.run?.includes('plan-android-beta.mjs')),
  "the plan is oxy's plan-android-beta.mjs",
);
check(
  String(jobs.report?.if).includes("needs.release-native.result == 'failure'") &&
    String(jobs.report?.if).includes("needs.plan.result == 'failure'") &&
    String(jobs.report?.if).includes("needs.release-tv.result == 'failure'"),
  'a failed plan or release is reported',
);

if (failures > 0) process.exit(1);
console.log('android-release triggers: ok');
