#!/usr/bin/env node

/**
 * Self-test of `web-chunk-guard.mjs`.
 *
 * Placement: the guard precedes every script, follows the theme prepaint when
 * there is one, passes `--check` in either build order, and is idempotent.
 * Behaviour (the script run against a fake window): a failed `/_expo/static/`
 * script or an uncaught chunk failure reloads once, after the pause; a second
 * failure inside the cooldown does not; nothing reloads once the app's own
 * recovery has registered; ordinary errors are ignored. The stamp key and
 * cooldown are the app's (`lib/chunkReload.web.ts`).
 */

import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  CHUNK_GUARD_SCRIPT,
  RELOAD_COOLDOWN_MS,
  RELOAD_DELAY_MS,
  RELOAD_STAMP_KEY,
  withChunkGuard,
} from './web-chunk-guard.mjs';

const packageRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const script = join(packageRoot, 'scripts', 'web-chunk-guard.mjs');

const INDEX_HTML = `<!DOCTYPE html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <title>Mention</title>
    <script src="/_expo/static/js/web/__common-abc.js" defer></script>
  </head>
  <body><div id="root"></div></body>
</html>
`;
const PREPAINT =
  '<style data-bloom-theme-bootstrap>:root{}</style><script data-bloom-theme-bootstrap>void 0</script>';

let failures = 0;
function check(name, condition) {
  if (condition) {
    console.log(`ok   ${name}`);
  } else {
    failures += 1;
    console.error(`FAIL ${name}`);
  }
}

function run(dir, ...args) {
  try {
    execFileSync(process.execPath, [script, dir, ...args], { stdio: 'pipe' });
    return true;
  } catch {
    return false;
  }
}

/** Run the guard against a fake window; returns its handles. */
function boot({ registered = false, now = 1_000_000, stamp } = {}) {
  const listeners = {};
  const timers = [];
  const storage = new Map(stamp === undefined ? [] : [[RELOAD_STAMP_KEY, String(stamp)]]);
  let reloads = 0;
  const window = {
    __mentionChunkRecovery: registered,
    addEventListener: (type, listener) => {
      listeners[type] = listener;
    },
    setTimeout: (fn, ms) => timers.push({ fn, ms }),
    location: {
      reload: () => {
        reloads += 1;
      },
    },
    sessionStorage: {
      getItem: (key) => storage.get(key) ?? null,
      setItem: (key, value) => storage.set(key, value),
    },
  };
  const realNow = Date.now;
  Date.now = () => now;
  try {
    new Function('window', CHUNK_GUARD_SCRIPT)(window);
  } finally {
    Date.now = realNow;
  }
  return {
    window,
    storage,
    fire(type, event) {
      const realNow2 = Date.now;
      Date.now = () => now;
      try {
        listeners[type](event);
      } finally {
        Date.now = realNow2;
      }
    },
    flush() {
      for (const { fn } of timers.splice(0)) fn();
      return reloads;
    },
    timers,
  };
}

const dir = mkdtempSync(join(tmpdir(), 'chunk-guard-'));
try {
  const file = join(dir, 'index.html');

  // Placement without a prepaint.
  writeFileSync(file, INDEX_HTML);
  check('writes the guard', run(dir));
  const written = readFileSync(file, 'utf8');
  const guardAt = written.indexOf('<script data-mention-chunk-guard>');
  check('the guard follows <meta charset>', guardAt > written.indexOf('<meta charset'));
  check('the guard precedes every chunk', guardAt < written.indexOf('/_expo/static/'));
  check('passes --check', run(dir, '--check'));
  check('is idempotent', run(dir) && readFileSync(file, 'utf8') === written);

  // Placement with a prepaint, in either order.
  const withPrepaint = INDEX_HTML.replace(
    '<meta charset="utf-8" />',
    `<meta charset="utf-8" />${PREPAINT}`,
  );
  const after = withChunkGuard(withPrepaint);
  check(
    'the guard follows the theme prepaint',
    after.indexOf('data-mention-chunk-guard') > after.indexOf('</script>'),
  );
  const guardFirst = withChunkGuard(INDEX_HTML).replace(
    '<meta charset="utf-8" />',
    `<meta charset="utf-8" />${PREPAINT}`,
  );
  check('either build order gives the same document', withChunkGuard(guardFirst) === after);

  writeFileSync(file, written.replace('Requiring unknown module', 'Requiring stale module'));
  check('a stale guard fails --check', !run(dir, '--check'));
  writeFileSync(file, INDEX_HTML.replace('<meta charset="utf-8" />', ''));
  check('a document without <meta charset> is refused', !run(dir));

  // Behaviour.
  let g = boot();
  g.fire('error', {
    target: { tagName: 'SCRIPT', src: 'https://mention.org/_expo/static/js/web/__common-71b6.js' },
  });
  check(
    'a failed boot chunk schedules a reload after the pause',
    g.timers.length === 1 && g.timers[0].ms === RELOAD_DELAY_MS,
  );
  g.fire('error', {
    target: { tagName: 'SCRIPT', src: 'https://mention.org/_expo/static/js/web/_layout-1fb1.js' },
  });
  check('reloads once for several failures', g.flush() === 1);

  g = boot();
  g.fire('unhandledrejection', {
    reason: Object.assign(new Error('x'), { name: 'AsyncRequireError' }),
  });
  check('reloads for an unhandled AsyncRequireError', g.flush() === 1);

  g = boot();
  g.fire('error', { error: new Error('Requiring unknown module "908".') });
  check('reloads for a module from a chunk that never loaded', g.flush() === 1);

  g = boot({ now: 1_000_000, stamp: 1_000_000 - RELOAD_COOLDOWN_MS + 1 });
  g.fire('unhandledrejection', {
    reason: Object.assign(new Error('x'), { name: 'AsyncRequireError' }),
  });
  check('does not reload again inside the cooldown', g.flush() === 0);

  g = boot({ now: 1_000_000, stamp: 1_000_000 - RELOAD_COOLDOWN_MS });
  g.fire('unhandledrejection', {
    reason: Object.assign(new Error('x'), { name: 'AsyncRequireError' }),
  });
  check(
    'reloads again once the cooldown is over',
    g.flush() === 1 && g.storage.get(RELOAD_STAMP_KEY) === '1000000',
  );

  g = boot({ registered: true });
  g.fire('error', { target: { tagName: 'SCRIPT', src: '/_expo/static/js/web/account.js' } });
  g.fire('unhandledrejection', {
    reason: Object.assign(new Error('x'), { name: 'AsyncRequireError' }),
  });
  check("stands down once the app's recovery is registered", g.flush() === 0);

  g = boot();
  g.fire('error', { target: { tagName: 'IMG', src: '/_expo/static/x.png' } });
  g.fire('error', { target: { tagName: 'SCRIPT', src: 'https://js.stripe.com/v3' } });
  g.fire('error', { error: new Error('Network request failed') });
  g.fire('unhandledrejection', { reason: 'boom' });
  check('ignores ordinary errors and other scripts', g.flush() === 0);

  // The stamp and cooldown are the app's, so the two never reload in a loop.
  const app = readFileSync(join(packageRoot, 'lib', 'chunkReload.web.ts'), 'utf8');
  check(
    "the stamp key is the app's",
    app.includes(`const RELOAD_STAMP_KEY = '${RELOAD_STAMP_KEY}';`),
  );
  check(
    "the cooldown is the app's",
    app.includes(
      `const RELOAD_COOLDOWN_MS = ${RELOAD_COOLDOWN_MS.toLocaleString('en').replace(',', '_')};`,
    ),
  );
  check('the app marks its recovery registered', app.includes('__mentionChunkRecovery = true'));
} finally {
  rmSync(dir, { recursive: true, force: true });
}

if (failures) {
  console.error(`${failures} check(s) failed`);
  process.exit(1);
}
