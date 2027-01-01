// Check the actual Expo entry points before bundling the production Worker.
// Shared limits live with the app in bundle-budgets.json.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';
import { startupScripts } from '../../packages/frontend/scripts/web-font-preload.mjs';
import { routePatterns } from './expo-routes.mjs';

export { routePatterns };

const here = dirname(fileURLToPath(import.meta.url));
const frontend = resolve(here, '../../packages/frontend');

export function inlineHashes(html) {
  const hashes = new Set();
  for (const [, attrs, body] of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)) {
    if (/\bsrc\s*=|\btype\s*=\s*["']application\/(?:ld\+)?json/i.test(attrs)) continue;
    const digest = createHash('sha256').update(body.replace(/\r\n?/g, '\n')).digest('base64');
    hashes.add(`'sha256-${digest}'`);
  }
  return [...hashes];
}

export function checkExport(dist, budgets) {
  const shell = readFileSync(join(dist, 'index.html'), 'utf8');
  const files = readdirSync(dist, { recursive: true }).filter((file) =>
    statSync(join(dist, file)).isFile(),
  );
  const paths = new Set(files.map((file) => `/${file}`));
  const scripts = new Set(startupScripts(shell));
  assert.ok(
    [...scripts].some((file) => /^\/_expo\/static\/js\/web\/entry-[a-f0-9]{32}\.js$/.test(file)),
    'Missing Expo Router entry',
  );
  assert.ok(
    shell.includes('data-bloom-theme-bootstrap') &&
      shell.includes('data-first-paint-font') &&
      shell.includes('data-route-layout') &&
      shell.includes("trustedTypes.createPolicy('default'"),
    'Missing theme, preloads or Trusted Types bootstrap',
  );
  assert.ok(
    !shell.includes('api.mention.earth') && !shell.includes('localhost:4110'),
    'Unexpected API host in the shell',
  );
  assert.ok(
    !paths.has('/_redirects') &&
      !paths.has('/_routes.json') &&
      !files.some((file) => file.endsWith('.map')),
    'The Worker serves clean release assets without Pages rewrites or source maps',
  );
  for (const file of [
    'manifest.json',
    'sw.js',
    'oxy-sw-register.js',
    'oxy-sw-base.js',
    'favicon.ico',
    'og-image.jpg',
    'watch-og.png',
  ])
    assert.ok(paths.has(`/${file}`), `Missing ${file}`);
  const manifest = JSON.parse(readFileSync(join(dist, 'manifest.json'), 'utf8'));
  for (const icon of manifest.icons) assert.ok(paths.has(icon.src), `Missing ${icon.src}`);
  for (const src of scripts) assert.ok(paths.has(src), `Missing script ${src}`);
  const headers = readFileSync(join(dist, '_headers'), 'utf8');
  for (const prefix of ['/_expo/static/', '/assets/']) {
    assert.ok(
      headers.includes(`${prefix}*\n  Cache-Control: public, max-age=31536000, immutable`),
      `Missing immutable rule for ${prefix}`,
    );
  }

  const metrics = {
    totalBytes: 0,
    javascriptBytes: 0,
    initialJavascriptBytes: 0,
    initialJavascriptGzipBytes: 0,
    fontBytes: 0,
    largestFileBytes: 0,
  };
  let production = false;
  for (const file of files) {
    const path = join(dist, file);
    const size = statSync(path).size;
    metrics.totalBytes += size;
    metrics.largestFileBytes = Math.max(metrics.largestFileBytes, size);
    if (/\.(woff2?|ttf|otf)$/i.test(file)) metrics.fontBytes += size;
    if (!file.endsWith('.js')) continue;
    metrics.javascriptBytes += size;
    const bytes = readFileSync(path);
    assert.ok(
      !bytes.includes('localhost:4110') && !bytes.includes('api.mention.earth'),
      `Unexpected API host in ${file}`,
    );
    if (bytes.includes('https://api.mention.org')) production = true;
    if (scripts.has(`/${file}`)) {
      metrics.initialJavascriptBytes += size;
      metrics.initialJavascriptGzipBytes += gzipSync(bytes, { level: 9 }).byteLength;
    }
  }
  assert.ok(production, 'Missing production Mention API');
  for (const [name, limit] of Object.entries(budgets)) {
    console.log(`check-first-load: ${name} ${metrics[name]} / ${limit}`);
    assert.ok(
      metrics[name] <= limit,
      `${name} exceeds the release budget by ${metrics[name] - limit} bytes`,
    );
  }

  const assets = [...paths].filter((path) => /^\/[^/_][^/]*$/.test(path) && path !== '/index.html');
  return { shell, hashes: inlineHashes(shell), assets };
}

function prepareWorker() {
  const dist = join(frontend, 'dist');
  assert.ok(existsSync(dist), 'Run deploy/web/build.sh first');
  const { budgets } = JSON.parse(readFileSync(join(frontend, 'bundle-budgets.json'), 'utf8'));
  const data = checkExport(dist, budgets);
  const routes = routePatterns(readdirSync(join(frontend, 'app'), { recursive: true }));
  for (const path of ['/', '/explore', '/compose', '/settings'])
    assert.ok(routes.includes(path), `Missing route ${path}`);
  const directory = join(here, 'dist');
  mkdirSync(directory, { recursive: true });
  writeFileSync(
    join(directory, 'worker.mjs'),
    `import {createWorker} from '../../../packages/frontend/worker/index.mjs';\nexport default createWorker(${JSON.stringify({ ...data, routes })});\n`,
  );
  console.log(
    `Prepared the Worker for ${routes.length} Expo routes, ${data.hashes.length} authorized inline scripts.`,
  );
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) prepareWorker();
