#!/usr/bin/env node

/**
 * The web entry imports the three persistent layouts. Preload that single
 * script in the head while CSS loads. Other screens and their shared chunks
 * follow Expo's route graph. CI verifies the layout sources in the entry,
 * and the browser test checks that navigation reuses this request.
 */

import { access, readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { startupScripts } from './web-font-preload.mjs';

/** Marker so a second run neither duplicates nor silently keeps a stale tag. */
const MARKER = 'data-route-layout';

const ENTRY = /^\/_expo\/static\/js\/web\/entry-[0-9a-f]{32}\.js$/;

export function preloadTag(href) {
  return `<link rel="preload" href="${href}" as="script" ${MARKER}>`;
}

/** Existing layout preload hrefs in `html`. */
export function preloadHrefs(html) {
  const tags = html.match(new RegExp(`<link\\b[^>]*\\b${MARKER}\\b[^>]*>`, 'g')) ?? [];
  return tags.map((tag) => tag.match(/\bhref="([^"]+)"/)?.[1]).filter(Boolean);
}

/**
 * Put exactly `hrefs` as layout preloads at the end of the `<head>`, replacing
 * any earlier ones. The font preload and the stylesheet stay ahead of them.
 */
export function injectPreloads(html, hrefs) {
  const withoutOld = html.replace(
    new RegExp(`[ \\t]*<link\\b[^>]*\\b${MARKER}\\b[^>]*>\\n?`, 'g'),
    '',
  );
  const headEnd = withoutOld.indexOf('</head>');
  if (headEnd === -1) throw new Error('index.html has no </head> to put the layout preloads in');
  const tags = hrefs.map((href) => `${preloadTag(href)}\n`).join('');
  const lineBreak = tags && withoutOld[headEnd - 1] !== '\n' ? '\n' : '';
  return `${withoutOld.slice(0, headEnd)}${lineBreak}${tags}${withoutOld.slice(headEnd)}`;
}

async function exists(path) {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

/**
 * Resolve the layout chunk hrefs from an export directory.
 * Returns `{ hrefs, failures }`; any failure means no preload can be trusted.
 */
export async function resolveLayoutHrefs(outputDirectory) {
  const indexPath = resolve(outputDirectory, 'index.html');
  if (!(await exists(indexPath))) return { hrefs: [], failures: ['index.html is missing'] };
  const scripts = startupScripts(await readFile(indexPath, 'utf8'));
  const hrefs = scripts.filter((href) => ENTRY.test(href));
  if (hrefs.length !== 1) {
    return { hrefs: [], failures: ['Expected exactly one same-origin Expo entry script'] };
  }
  const failures = [];
  for (const href of hrefs) {
    if (!(await exists(resolve(outputDirectory, `.${decodeURI(href)}`)))) {
      failures.push(`${href} is named by the HTML but is not in the export`);
    }
  }
  return { hrefs, failures };
}

/** Verify `index.html` preloads exactly the layout chunks. Returns failures. */
export async function checkLayoutPreloads(outputDirectory) {
  const { hrefs, failures } = await resolveLayoutHrefs(outputDirectory);
  if (failures.length > 0) return failures;
  const present = preloadHrefs(await readFile(resolve(outputDirectory, 'index.html'), 'utf8'));
  if (new Set(present).size !== present.length) failures.push('Duplicate startup preload');
  for (const href of hrefs.filter((href) => !present.includes(href))) {
    failures.push(
      `index.html does not preload ${href} (run scripts/web-layout-preload.mjs after expo export)`,
    );
  }
  for (const href of present.filter((href) => !hrefs.includes(href))) {
    failures.push(`index.html preloads ${href}, which is not the Expo entry`);
  }
  return failures;
}

async function main() {
  const args = process.argv.slice(2);
  const check = args.includes('--check');
  const positional = args.filter((arg) => !arg.startsWith('--'));
  const outputDirectory = resolve(positional[0] ?? 'dist');

  if (check) {
    const failures = await checkLayoutPreloads(outputDirectory);
    if (failures.length > 0) {
      console.error(`Layout preload check failed for ${outputDirectory}:`);
      for (const failure of failures) console.error(`- ${failure}`);
      process.exit(1);
    }
    console.log(`index.html preloads the shared Expo layout entry: ${outputDirectory}`);
    return;
  }

  const { hrefs, failures } = await resolveLayoutHrefs(outputDirectory);
  if (failures.length > 0) {
    console.error(`Cannot preload the route layout chunks for ${outputDirectory}:`);
    for (const failure of failures) console.error(`- ${failure}`);
    process.exit(1);
  }
  const indexPath = resolve(outputDirectory, 'index.html');
  await writeFile(indexPath, injectPreloads(await readFile(indexPath, 'utf8'), hrefs));
  for (const href of hrefs) console.log(`Preloading ${href}`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await main();
}
