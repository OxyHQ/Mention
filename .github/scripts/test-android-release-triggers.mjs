// Mention for Android (`release-native`) releases itself to Play's production track, every user at once: on a push to main that
// touches the app, a daily cron and a dispatch, only when the plan says so, one at a time, and a failure opens an issue. A
// dispatch with `halt` builds nothing and halts the newest production release. Its TV bundle (`release-tv`) follows each phone
// release at the same version, on the production track's TV form factor (`tv:production`), once enabled. Nothing is published
// to a testing track.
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
    JSON.stringify(['production', 'none']) &&
    on.workflow_dispatch?.inputs?.['native-track']?.default === 'production',
  'a dispatch releases to production by default, or builds only (none): never a testing track',
);
check(
  on.workflow_dispatch?.inputs?.halt?.type === 'boolean' &&
    on.workflow_dispatch?.inputs?.halt?.default === false,
  'a dispatch can halt, off by default',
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
    JSON.stringify([
      'plan',
      'release-native',
      'release-tv',
      'halt',
      'promote-native',
      'promote-tv',
      'report',
    ]),
  `plan, release-native, release-tv, halt, promote-native, promote-tv and report, found: ${Object.keys(jobs).join(', ')}`,
);
check(
  jobs.plan?.if === expression('!inputs.halt && !inputs.promote-version-code'),
  'a halt or a promotion plans and builds nothing',
);
const promote = jobs['promote-native'] ?? {};
check(
  promote.with?.['promote-version-code'] === expression('inputs.promote-version-code') &&
    promote.with?.['play-track'] === 'production' &&
    jobs['promote-tv']?.with?.tv === true &&
    jobs['promote-tv']?.with?.['play-track'] === 'production',
  "a promotion releases the phone's versionCode, and the TV's, on production",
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
  release.with?.['play-track'] === expression("inputs.native-track || 'production'"),
  'release-native goes to production',
);
check(
  release.with?.rollout === undefined,
  'a production release is for every user at once, not staged',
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
  "release-tv is the phone's version and track (production's TV form factor), of the same package",
);
const halt = jobs.halt ?? {};
check(
  halt.if === expression("github.event_name == 'workflow_dispatch' && inputs.halt") &&
    halt.uses === release.uses &&
    halt.with?.halt === true &&
    halt.with?.['play-track'] === 'production' &&
    halt.with?.['expect-package'] === 'org.mention.app',
  "halt is oxy's workflow halting the newest production release of org.mention.app, only when dispatched",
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

const tracks = Object.values(jobs)
  .map((job) => job.with?.['play-track'])
  .filter((track) => track !== undefined);
check(
  tracks.every((track) => !/beta|alpha|internal/.test(track)) &&
    !on.workflow_dispatch?.inputs?.['native-track']?.options?.some((track) =>
      /beta|alpha|internal/.test(track),
    ),
  `no job or dispatch publishes to a testing track (beta, alpha, internal), found: ${tracks.join(', ')}`,
);

if (failures > 0) process.exit(1);
console.log('android-release triggers: ok');
