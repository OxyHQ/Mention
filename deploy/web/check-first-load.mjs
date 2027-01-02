// Check the actual Expo entry points before bundling the production Worker.
// Shared limits live with the app in bundle-budgets.json.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';
import { parse } from 'parse5';
import { startupScripts } from '../../packages/frontend/scripts/web-font-preload.mjs';
import { routePatterns } from './expo-routes.mjs';

export { routePatterns };

const here = dirname(fileURLToPath(import.meta.url));
const frontend = resolve(here, '../../packages/frontend');

// Hash exactly the text the HTML parser gives an inline script. A selector
// over the parsed document also skips comments and inert template contents.
export function inlineScripts(html) {
  const sources = [];
  function visit(node) {
    if (node.tagName === 'script') {
      const attrs = new Map(node.attrs.map(({ name, value }) => [name, value]));
      const type = attrs.get('type')?.trim().toLowerCase();
      if (attrs.has('src') || type === 'application/json' || type === 'application/ld+json') return;
      sources.push(node.childNodes.map((child) => child.value).join(''));
      return;
    }
    node.childNodes?.forEach(visit);
  }
  visit(parse(html));
  return sources;
}

export function inlineHashes(html) {
  return [
    ...new Set(
      inlineScripts(html).map((body) => {
        const digest = createHash('sha256').update(body).digest('base64');
        return `'sha256-${digest}'`;
      }),
    ),
  ];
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
    'allo-engine.js',
    'favicon.ico',
    'og-image.jpg',
    'watch-og.png',
  ])
    assert.ok(paths.has(`/${file}`), `Missing ${file}`);
  const manifest = JSON.parse(readFileSync(join(dist, 'manifest.json'), 'utf8'));
  for (const icon of manifest.icons) assert.ok(paths.has(icon.src), `Missing ${icon.src}`);
  for (const src of scripts) assert.ok(paths.has(src), `Missing script ${src}`);
  const headers = readFileSync(join(dist, '_headers'), 'utf8');
  assert.ok(
    headers.includes('/allo-engine.js\n  Cache-Control: no-store'),
    'The chat worker must not enter the service worker cache',
  );
  assert.ok(!scripts.has('/allo-engine.js'), 'The chat worker cannot be a startup script');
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
    // The same marker the Allo production build checks. Chat stays on demand,
    // and the engine must never execute in the page, even in a lazy chunk.
    assert.equal(
      bytes.includes('__wbg_alloengine_free'),
      file === 'allo-engine.js',
      `Expected the Allo engine only in its dedicated worker, checked ${file}`,
    );
    assert.ok(
      !bytes.includes('localhost:4110') && !bytes.includes('api.mention.earth'),
      `Unexpected API host in ${file}`,
    );
    // The API base is a complete URL literal in the Expo bundle. A path,
    // query or hostname containing that text is not a deployment target.
    if (!production && /(["'`])https:\/\/api\.mention\.org\/?\1/.test(bytes.toString('utf8'))) {
      production = true;
    }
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
