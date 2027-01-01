/**
 * The web Worker owns its name and its hostname.
 *
 * `deploy/web/wrangler.production.toml` is the Expo web app on
 * `mention.org` (`mention-web-production`, a zone route in front of the apex's DNS record,
 * deploy-web.yml). `wrangler deploy` replaces whatever Worker has the configured name and claims
 * whatever route or custom domain is configured, with no error from Cloudflare, so a config that named
 * another Worker or host would overwrite it. Static: it reads the file the deploy workflow deploys from.
 */

import { readFileSync } from 'node:fs';

const EXPECTED = [
  {
    file: 'deploy/web/wrangler.production.toml',
    name: 'mention-web-production',
    routes: ['mention.org/*'],
    zone: 'mention.org',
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

for (const { file, name, routes, hosts, zone } of EXPECTED) {
  const lines = significantLines(readFileSync(file, 'utf8'));
  for (const setting of [
    'main = "dist/worker.mjs"',
    'preview_urls = false',
    'binding = "ASSETS"',
    'directory = "../../packages/frontend/dist"',
    'run_worker_first = true',
    'not_found_handling = "none"',
    'BLOOM_EDGE_BOT_HEADER = "x-verified-bot"',
  ]) {
    if (!lines.includes(setting)) failures.push(`${file}: missing ${setting}`);
  }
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
  if (zone) {
    // Zone routes in front of the host's own DNS record: none is a custom domain, each names the zone.
    const zones = lines.filter((line) => line === `zone_name = "${zone}"`).length;
    if (customDomains !== 0 || zones !== patterns.length) {
      failures.push(
        `${file}: every route must be a zone route of ${zone} (zone_name), not a custom domain.`,
      );
    }
  } else if (customDomains !== patterns.length) {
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
