// Mention for Android (`release-native`) releases itself to Play's production track, every user at once: on a push to main that
// touches the Android app, a daily cron and a dispatch, only when the plan says so, one at a time, and a failure opens an issue.
// The plan (oxy's plan-android-beta.mjs, whose own tests cover the 24-hour window and the dispatch override) holds a push or the
// cron until the last release is 24 hours old and something the app is built from changed; a dispatch releases at once. A
// dispatch with `halt` builds nothing and halts the newest production release. Its TV bundle (`release-tv`) follows each phone
// release at the same version, on the production track's TV form factor (`tv:production`), once enabled. Nothing is published
// to a testing track.
// Run: bun .github/scripts/test-android-release-triggers.mjs

import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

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
check(
  on.schedule?.length === 1,
  "one daily cron, the backstop for a quiet day's pending changes and the repositories beside the app",
);

// GitHub's `paths` filter: the last pattern a file matches decides, `!` excludes; `**` crosses folders, `*` does not.
const glob = (pattern) =>
  new RegExp(
    `^${pattern.replace(/\*\*\/|\*\*|\*|[.+^${}()|[\]\\]/g, (token) =>
      token === '**/' ? '(?:.*/)?' : token === '**' ? '.*' : token === '*' ? '[^/]*' : `\\${token}`,
    )}$`,
  );
const pushStarts = (file) => {
  let included = false;
  for (const pattern of on.push?.paths ?? []) {
    const negated = pattern.startsWith('!');
    if (glob(negated ? pattern.slice(1) : pattern).test(file)) included = !negated;
  }
  return included;
};
// What the Android app is built from starts a run; a backend-only or web-only change never does.
const android = [
  'packages/frontend/components/Home/Home.bloom',
  'packages/frontend/app/index.bloom',
  'packages/frontend/bloom.json',
  'packages/frontend/toolchain/package.json',
  'packages/frontend/toolchain/bun.lock',
  'packages/frontend/assets/images/mention-icon.png',
  'packages/frontend/components/Home/Home.android.bloom',
  'packages/shared-types/Package.bloom',
  'packages/shared-types/Sources/MentionTypes/Post.bloom',
  'google-services.json',
];
const notAndroid = [
  'packages/backend/src/routes/feed.ts',
  'packages/mcp/src/index.ts',
  'packages/shared-types/src/post.ts',
  'packages/frontend/public/sw.js',
  'packages/frontend/app/_layout.web.bloom',
  'packages/frontend/components/Home/HomePlatform.web.bloom',
  'packages/frontend/README.md',
  'packages/frontend/docs/story-editor.md',
  'docs/AWS_DEPLOYMENT.md',
  '.github/workflows/deploy-web.yml',
];
for (const file of android) check(pushStarts(file), `a push touching ${file} starts a run`);
for (const file of notAndroid)
  check(!pushStarts(file), `a push touching only ${file} starts no run`);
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
const planStep = jobs.plan?.steps?.find((step) => step.run?.includes('plan-android-beta.mjs'));
check(planStep, "the plan is oxy's plan-android-beta.mjs");
// The 24-hour window holds a push or the cron, never a dispatch: the plan must know which one started the run, and nothing
// before it may stop a dispatch.
check(
  planStep?.env?.EVENT === expression('github.event_name'),
  'the plan is told the event, so a dispatch skips the daily wait and a push or the cron does not',
);
check(
  !String(jobs.plan?.if).includes('event_name') && !String(release.if).includes('event_name'),
  'a dispatch (the urgent path) reaches the plan and the release like any run, never filtered out',
);

// Change detection: the plan counts `git log <last tag>..HEAD -- APP_PATHS`. Each kind of change, in a scratch repository.
const appPaths = String(planStep?.env?.APP_PATHS ?? '')
  .split(/\s+/)
  .filter(Boolean);
check(appPaths.length > 0, 'the plan names the paths the Android app is built from');
const dir = mkdtempSync(join(tmpdir(), 'android-release-'));
try {
  const git = (...args) =>
    execFileSync(
      'git',
      ['-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', ...args],
      { cwd: dir, encoding: 'utf8' },
    ).trim();
  const commit = (file) => {
    mkdirSync(dirname(join(dir, file)), { recursive: true });
    writeFileSync(join(dir, file), file);
    git('add', '-A');
    git('commit', '-q', '-m', file);
  };
  git('init', '-q');
  commit('README.md');
  git('tag', 'android-native-v2.3.40');
  const counted = () =>
    git('log', '--format=%s', 'android-native-v2.3.40..HEAD', '--', ...appPaths)
      .split('\n')
      .filter(Boolean);
  for (const file of notAndroid) commit(file);
  check(
    counted().length === 0,
    `backend-only and web-only changes are no change of the app's own, found: ${counted().join(', ')}`,
  );
  const own = android;
  for (const file of own) commit(file);
  check(
    JSON.stringify(counted().sort()) === JSON.stringify([...own].sort()),
    `each change to the Android app counts, found: ${counted().join(', ')}`,
  );
} finally {
  rmSync(dir, { recursive: true, force: true });
}
// The repositories beside the app come from its pins (packages/frontend/pins/, sdk-pins.sh): the pins step writes UPSTREAM
// for the plan and the `refs` the build clones; the plan step names no line of its own.
const pinsStep = (jobs.plan?.steps ?? []).find((step) => step.id === 'pins');
const pinsRun = String(pinsStep?.run ?? '');
const upstream = (/UPSTREAM=([^"]*)"/.exec(pinsRun) ?? [])[1] ?? '';
check(pinsRun.includes('sdk-pins.sh'), 'the plan reads the app pins');
check(
  planStep?.env?.UPSTREAM === undefined,
  'the plan step names no repository line of its own (the pins step sets UPSTREAM)',
);
check(!/\bBloom@/.test(upstream), 'the release plan never looks up Bloom source commits');
for (const job of [release, tv]) {
  check(
    job.with?.['bloom-toolchain'] === 'packages/frontend/toolchain',
    'phone and TV use the locked Bloom package',
  );
  check(
    job.with?.['bloom-refs'] === expression('needs.plan.outputs.bloom-refs'),
    'phone and TV use the same SDKs',
  );
}
check(
  jobs.plan?.outputs?.['bloom-refs'] === expression('steps.pins.outputs.refs'),
  'the build clones the pinned commits',
);
const refsLine = (/echo "refs=([^"]*)"/.exec(pinsRun) ?? [])[1] ?? '';
check(!/\bBloom=/.test(refsLine), 'only SDKs are checked out beside the app');
for (const repo of ['oxy', 'Allo', 'Gemies', 'Clarity']) {
  check(
    upstream.includes(`${repo}@\${at[${repo}]}`),
    `the plan follows ${repo}'s pin, a repository the app reads`,
  );
  check(refsLine.includes(`${repo}=\${at[${repo}]}`), `the build clones ${repo} at its pin`);
}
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
