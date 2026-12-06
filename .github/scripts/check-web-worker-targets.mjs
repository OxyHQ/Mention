/**
 * The two web Workers own their names and their hostnames, and no hostname belongs to two Workers.
 *
 * `packages/frontend/wrangler.toml` is the production shell Worker (`mention-frontend`,
 * `shell.mention.earth`, reached through the backend's `apexFrontendProxy`). `deploy/web/wrangler.toml`
 * is the Bloom web app (`mention-web`), served at `beta.mention.org` and later at `mention.org`.
 * `wrangler deploy` replaces whatever Worker has the configured name and claims whatever custom
 * domain is configured, with no error from Cloudflare, so a config that named the other's Worker or
 * host would overwrite it. Static: it reads the files the deploy workflows deploy from.
 *
 * The Bloom web app's host is the only line meant to change when it leaves the beta: it may be
 * `beta.mention.org` or `mention.org`, and the apex only once no other config claims it.
 */

import { readFileSync } from 'node:fs';

const EXPECTED = [
  {
    file: 'packages/frontend/wrangler.toml',
    name: 'mention-frontend',
    routes: ['shell.mention.earth'],
  },
  {
    file: 'deploy/web/wrangler.toml',
    name: 'mention-web',
    hosts: ['beta.mention.org', 'mention.org'],
  },
];

/** The TOML lines that carry meaning: comments and blank lines dropped. */
function significantLines(text) {
  return text
    .split('\n')
    .map((line) => line.replace(/#.*$/, '').trim())
    .filter((line) => line !== '');
}

const failures = [];
const claimed = new Map();

for (const { file, name, routes, hosts } of EXPECTED) {
  const lines = significantLines(readFileSync(file, 'utf8'));
  const names = lines
    .map((line) => /^name\s*=\s*"([^"]*)"$/.exec(line)?.[1])
    .filter((value) => value !== undefined);
  if (names.length !== 1 || names[0] !== name) {
    failures.push(`${file}: the Worker name is ${JSON.stringify(names)}, expected ["${name}"].`);
  }
  const patterns = lines
    .map((line) => /^pattern\s*=\s*"([^"]*)"$/.exec(line)?.[1])
    .filter((value) => value !== undefined);
  if (routes) {
    if (JSON.stringify([...patterns].sort()) !== JSON.stringify([...routes].sort())) {
      failures.push(
        `${file}: the routes are ${JSON.stringify(patterns)}, expected ${JSON.stringify(routes)}.`,
      );
    }
  } else if (patterns.length !== 1 || !hosts.includes(patterns[0])) {
    failures.push(
      `${file}: the routes are ${JSON.stringify(patterns)}, expected exactly one of ${JSON.stringify(hosts)}.`,
    );
  }
  const customDomains = lines.filter((line) => /^custom_domain\s*=\s*true$/.test(line)).length;
  if (customDomains !== patterns.length) {
    failures.push(
      `${file}: ${customDomains} of ${patterns.length} routes are custom domains; every route must be.`,
    );
  }
  if (!lines.some((line) => /^workers_dev\s*=\s*false$/.test(line))) {
    failures.push(
      `${file}: \`workers_dev = false\` is missing; the Worker would answer on workers.dev too.`,
    );
  }
  for (const pattern of patterns) {
    const owner = claimed.get(pattern);
    if (owner !== undefined) {
      failures.push(
        `${file}: \`${pattern}\` is also a route of ${owner}; a hostname belongs to one Worker.`,
      );
    }
    claimed.set(pattern, file);
  }
}

if (failures.length > 0) {
  console.error('check-web-worker-targets: a web app would deploy somewhere else:\n');
  for (const failure of failures) console.error(`  - ${failure}`);
  process.exit(1);
}

console.log(
  `check-web-worker-targets: ${EXPECTED.map((entry) => entry.name).join(', ')} → ${[...claimed.keys()].join(', ')}.`,
);
