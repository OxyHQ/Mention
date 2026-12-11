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
 * The second mark is a title drawn as the sheet's first row: the first view of what a
 * `BottomSheet` shows (its own content, or the root stack of a view it shows), down
 * through the stacks it opens with, is a title `Text` (at a title's size, bold,
 * semibold or a heading; a section's heading at the text's size is the content's). Comments are stripped
 * first. `test-validate-sheet-headers.mjs` mutation-tests it.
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

/** `text` from the `{` or `(` at `open` to its match, exclusive. */
function block(text, open) {
  const opener = text[open];
  const shut = opener === '{' ? '}' : ')';
  let depth = 0;
  for (let k = open; k < text.length; k += 1) {
    if (text[k] === opener) depth += 1;
    else if (text[k] === shut) {
      depth -= 1;
      if (depth === 0) return text.slice(open + 1, k);
    }
  }
  return text.slice(open + 1);
}

const STACK = /^(?:VStack|HStack|ZStack|Group|ScrollView)\b[^{]*\{\s*$/;
const HEADING_SIZE = /\.font\((?:\.lg|\.xl|\.xxl|\.title\d?|"1[89]"|"2\d")\)/;

/** Whether the first view of `body` (down through the stacks it opens with) is a heading `Text`. */
export function opensWithTitle(body) {
  const lines = body.split('\n');
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i].trim();
    if (line === '' || line.startsWith('let ') || line.startsWith('var ')) continue;
    if (STACK.test(line)) continue;
    if (!line.startsWith('Text(')) return false;
    // The Text's chain: its line and the modifier lines under it.
    let chain = line;
    for (let k = i + 1; k < lines.length && /^\s*[.)]/.test(lines[k]); k += 1)
      chain += lines[k].trim();
    // A title's size, and its weight or its heading role (a section's heading, at the text's own size, is the content's).
    return (
      HEADING_SIZE.test(chain) &&
      /\.weight\(\.(?:bold|semibold)\)|\.role\(\.header\)|\.headingLevel\(/.test(chain)
    );
  }
  return false;
}

/** Each view a file shows in a `BottomSheet`, and each `BottomSheet`'s own content, with its line. */
function sheetContents(text) {
  const found = [];
  const sheet = /\bBottomSheet\s*([{(])/g;
  for (let match = sheet.exec(text); match; match = sheet.exec(text)) {
    const inner = block(text, match.index + match[0].length - 1);
    const line = text.slice(0, match.index).split('\n').length;
    found.push({
      line,
      inner,
      names: [...inner.matchAll(/\b([A-Z][A-Za-z0-9]+)\(/g)].map((m) => m[1]),
    });
  }
  return found;
}

/** Every view struct of the app: its body's text, by name. */
function bodies(sources) {
  const byName = new Map();
  for (const [path, text] of sources) {
    const struct = /\bstruct\s+([A-Z][A-Za-z0-9]*)\s*:\s*View\s*\{/g;
    for (let match = struct.exec(text); match; match = struct.exec(text)) {
      const own = block(text, match.index + match[0].length - 1);
      const at = own.search(/\bvar body: some View \{/);
      if (at < 0) continue;
      const open = own.indexOf('{', at);
      const start =
        text.slice(0, match.index).split('\n').length + own.slice(0, open).split('\n').length - 1;
      byName.set(match[1], { path, body: block(own, open), line: start });
    }
  }
  return byName;
}

const files = await walk(join(repositoryRoot, FRONTEND));
const failures = [];
if (files.length < MINIMUM_FILES) {
  failures.push(
    `scanned ${files.length} .bloom files under ${FRONTEND}, expected at least ${MINIMUM_FILES}: the traversal is broken or the tree moved`,
  );
}
const sources = [];
for (const file of files)
  sources.push([
    relative(join(repositoryRoot, FRONTEND), file),
    stripComments(await readFile(file, 'utf8')),
  ]);
const views = bodies(sources);
const titled = new Set();
for (const [path, text] of sources) {
  for (const { line, inner, names } of sheetContents(text)) {
    if (opensWithTitle(inner)) titled.add(`${path}:${line}`);
    for (const name of names) {
      const view = views.get(name);
      if (view && opensWithTitle(view.body)) titled.add(`${view.path}:${view.line}`);
    }
  }
}
for (const at of titled) {
  failures.push(
    `${FRONTEND}/${at}  a sheet's title drawn as its first row: a sheet's title is its TopToolbar's (\`.topToolbar(TopToolbar(title))\`, Bloom's ADR 0018)`,
  );
}
for (const [path, source] of sources) {
  if (ALLOWED.has(path)) continue;
  for (const { line } of handMadeCloses(source)) {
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
