#!/usr/bin/env bun

/**
 * No sheet or dialog of the Bloom app (`packages/frontend`) draws its own header.
 *
 * A sheet's header is Bloom's TopToolbar (Bloom's ADR 0018): the content declares
 * `.topToolbar(TopToolbar(title).toolbar { … })`, the sheet puts its grabber at the
 * toolbar's top and ends it with its close. About thirty sheets once drew a row of
 * their own instead (an `HStack` of a `Text` and a close `Button`), each with its own
 * padding, font and close, under a grabber that looked detached.
 *
 * The mark of such a row is its close: a `Button(Icon(.close))` named "Close" (its
 * label the `common.close` string), written in a view. A close inside a toolbar's
 * items (`.toolbar { … }`, `.toolbarLeading(…)`: a panel's or a screen's own close
 * beside its title) is the toolbar's and allowed, and so is one of `ALLOWED` (a close
 * that is not a sheet's header, with why). A × that removes or denies something (an
 * attachment, a search, a request) is named for what it does and is not read.
 * Comments are stripped first. `test-validate-sheet-headers.mjs` mutation-tests it.
 */

import { readdir, readFile } from 'node:fs/promises';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { stripComments } from './lib/bloom-source.mjs';

const repositoryRoot = process.env.SHEET_HEADERS_ROOT
  ? resolve(process.env.SHEET_HEADERS_ROOT)
  : resolve(dirname(fileURLToPath(import.meta.url)), '..');
const FRONTEND = 'packages/frontend';
const SKIP_DIRS = new Set(['node_modules', 'build', 'dist', 'public', 'assets', 'locales']);
const MINIMUM_FILES = 40;

/** Closes that are not a sheet's header. */
const ALLOWED = new Map([
  // The transcript beside the watch page's player on a wide window (inline, not a sheet): its panel's row on the page.
  ['components/Watch/WatchTranscript.bloom', 'the inline transcript panel on the watch page'],
]);

async function walk(dir) {
  const found = [];
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return found;
  }
  for (const entry of entries) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (!SKIP_DIRS.has(entry.name) && !entry.name.startsWith('.'))
        found.push(...(await walk(full)));
    } else if (entry.name.endsWith('.bloom') && !entry.name.endsWith('.test.bloom')) {
      found.push(full);
    }
  }
  return found;
}

/** Whether `index` of `source` is inside a toolbar's items: `.toolbar { … }`, `.toolbarLeading { … }` or their `( … )` form. */
function insideToolbarItems(source, index) {
  const opener = /\.toolbar(?:Leading)?\s*[{(]/g;
  for (let match = opener.exec(source); match && match.index < index; match = opener.exec(source)) {
    const open = source[match.index + match[0].length - 1];
    const shut = open === '{' ? '}' : ')';
    let depth = 0;
    let end = source.length;
    for (let k = match.index + match[0].length - 1; k < source.length; k += 1) {
      if (source[k] === open) depth += 1;
      else if (source[k] === shut) {
        depth -= 1;
        if (depth === 0) {
          end = k;
          break;
        }
      }
    }
    if (index < end) return true;
  }
  return false;
}

/** The hand-made closes of one file: `{ line }` for each. */
export function handMadeCloses(source) {
  const text = stripComments(source);
  const found = [];
  const close = /Button\(\s*Icon\(\s*\.close\s*\)\s*\)/g;
  for (let match = close.exec(text); match; match = close.exec(text)) {
    // Its chain, up to the next view on a line of its own: named "Close"?
    const rest = text.slice(match.index + match[0].length);
    const next = rest.search(/\n\s*(?:[A-Z][A-Za-z]*\(|\}|if |for |let )/);
    const chain = next < 0 ? rest : rest.slice(0, next);
    if (!chain.includes('"common.close"')) continue;
    if (insideToolbarItems(text, match.index)) continue;
    found.push({ line: text.slice(0, match.index).split('\n').length });
  }
  return found;
}

const files = await walk(join(repositoryRoot, FRONTEND));
const failures = [];
if (files.length < MINIMUM_FILES) {
  failures.push(
    `scanned ${files.length} .bloom files under ${FRONTEND}, expected at least ${MINIMUM_FILES}: the traversal is broken or the tree moved`,
  );
}
for (const file of files) {
  const path = relative(join(repositoryRoot, FRONTEND), file);
  if (ALLOWED.has(path)) continue;
  for (const { line } of handMadeCloses(await readFile(file, 'utf8'))) {
    failures.push(
      `${FRONTEND}/${path}:${line}  a close drawn by hand: a sheet's header is its TopToolbar (\`.topToolbar(TopToolbar(title))\`), which ends with the sheet's close (Bloom's ADR 0018)`,
    );
  }
}
if (failures.length > 0) {
  console.error(`validate-sheet-headers: ${failures.length} problem(s)\n${failures.join('\n')}`);
  process.exit(1);
}
console.log(`validate-sheet-headers: ${files.length} files, no sheet draws its own header`);
