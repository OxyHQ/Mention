#!/usr/bin/env bun

/**
 * Fails on a literal user-facing string written straight into a Bloom view.
 *
 * Every word the app shows goes through `String(localized: "key",
 * defaultValue: "English")`, with the key in all fifteen catalogs (checked by
 * `validate-i18n.mjs`). A `Text("Save")` slips past that check — it has no key
 * to look up — and renders English in every language, so this one reads the
 * calls that put words on screen and asks that their text be localized:
 *
 * - the first argument of a view or control that shows it: `Text("…")`,
 *   `Button("…")`, `EmptyState("…")`, `Label("…")`, `Item("…")`, …;
 * - the argument of a modifier that shows or speaks it: `.label("…")`,
 *   `.placeholder("…")`, `.title("…")`, `.accessibilityLabel("…")`, …;
 * - a toast: `toast("…")`, `toast.error("…")`, `toast.success("…")`;
 * - an argument whose label says it is display text, in any call or
 *   initializer: `confirm(title: "…", message: "…")`, `Tab(title: "…")`,
 *   `Row(label: "…", description: "…")`, `placeholder: "…"`, ….
 *
 * Both branches of a ternary in those places count (`Text(on ? "On" : "Off")`).
 * A literal inside a nested call (`Text(format("…"))`), a closure or an array
 * belongs to that inner construct and is not read, which keeps the check exact
 * rather than guessing at every string in the app.
 *
 * Words that are the same in every language — brand names, symbols — sit in
 * ALLOWED_LITERALS; a file whose strings are not translations at all (language
 * names, the backend's SEO heads) in EXEMPT_FILES. Strings knowingly still
 * English are declared per file in `scripts/bloom-literals-known.json`, a list
 * that must only shrink: a declared string that is gone fails until its line is
 * deleted.
 */

import { readdir, readFile } from 'node:fs/promises';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const repositoryRoot =
  process.env.BLOOM_LITERALS_ROOT ?? resolve(dirname(fileURLToPath(import.meta.url)), '..');
const frontendRoot = resolve(repositoryRoot, 'packages/frontend');
const knownPath = resolve(repositoryRoot, 'scripts/bloom-literals-known.json');

const SOURCE_DIRECTORIES = ['app', 'components', 'lib', 'state', 'widgets'];
const EXCLUDED_PATH = /(?:^|\/)(?:__tests__|__mocks__)(?:\/|$)|\.test\.bloom$/;

/** Views and controls whose first argument is text they show. */
const POSITIONAL_TEXT_CALLS = new Set([
  'Text',
  'Button',
  'EmptyState',
  'Label',
  'Item',
  'Toggle',
  'Section',
  'TextField',
  'SecureField',
  'TextEditor',
  'Link',
  'Badge',
  'Chip',
  'Pill',
  'Tag',
  'Banner',
  'Callout',
  'Menu',
  'MenuItem',
  'NavigationTitle',
  'toast',
  'toast.error',
  'toast.success',
  'toast.info',
  'toast.warning',
  '.label',
  '.placeholder',
  '.title',
  '.subtitle',
  '.description',
  '.caption',
  '.hint',
  '.navigationTitle',
  '.accessibilityLabel',
  '.accessibilityHint',
  '.accessibilityValue',
  '.tooltip',
  '.help',
]);

/** Argument labels that hold display text, whatever the call. */
const TEXT_ARGUMENT_LABELS = new Set([
  'title',
  'subtitle',
  'message',
  'label',
  'description',
  'placeholder',
  'caption',
  'heading',
  'body',
  'hint',
  'confirmLabel',
  'cancelLabel',
  'confirmTitle',
  'cancelTitle',
  'actionLabel',
  'buttonLabel',
  'emptyTitle',
  'emptyMessage',
  'emptyDescription',
  'accessibilityLabel',
  'titleDefault',
  'descDefault',
  'descriptionDefault',
  'labelDefault',
]);

/** Calls whose arguments are never display text, whatever their labels say. */
const NON_DISPLAY_CALLS = new Set([
  'String',
  'print',
  'fatal',
  'log',
  'debugLog',
  'fetch',
  'request',
]);

/** Words that read the same in every language. */
const ALLOWED_LITERALS = new Set([
  'Mention',
  'Oxy',
  'Mercaria',
  'Homiio',
  'Vibbr',
  'Claude',
  'Cursor',
  'Mastodon',
  'Bluesky',
  'GitHub',
  'Google',
  'Apple',
  'Stripe',
  'Alia',
  'Allo',
  'MCP',
  'RSS',
  'URL',
  'GIF',
  'OK',
  'Plus',
  'CrowdSource',
  // The alt-text badge on media, written ALT in every language (as the
  // original app and the platforms it follows do).
  'ALT',
  // Type specimens on the text tools' font buttons, the same in every script.
  'A',
  'Aa',
]);

/**
 * Literals in one file that look like copy and are not: internal tags handed to
 * an argument named like text, formats the user types in.
 */
const ALLOWED_IN_FILE = new Map([
  // SearchRow's status row carries its state in `title`; the row draws the
  // localized words for it.
  ['components/Search/SearchScreen.bloom', new Set(['loading', 'error', 'empty'])],
  // The time field's placeholder is the format the user types, not words.
  ['components/Composer/ComposeKinds.bloom', new Set(['HH:mm'])],
  // A time range in UTC: the zone's code is the same in every language.
  ['components/Insights/InsightsScreens.bloom', new Set(['\\(f.range) · UTC'])],
  ['components/Insights/InsightsView.bloom', new Set(['\\(f.range) · UTC'])],
]);

/** Files whose strings are not UI copy to translate. */
const EXEMPT_FILES = new Map([
  [
    'lib/Core/ContentLanguages.bloom',
    'language names: each is its own endonym or the English name the backend matches',
  ],
  [
    'lib/Core/PageHead.bloom',
    "the SEO document heads, which mirror the backend's English heads crawlers read",
  ],
]);

/**
 * A literal shows words when, with its interpolations and escapes removed, a
 * letter remains — `"\u{00B7}"` and `" · "` do not. A dotted key
 * (`"explore.tabs.all"`, looked up by the view it is handed to) is not words.
 */
export function showsWords(text) {
  const plain = text
    .replace(/\\u\{[0-9A-Fa-f]+\}/g, '')
    .replace(/\\./g, '')
    .trim();
  if (/^[a-z][A-Za-z0-9_]*(?:\.[A-Za-z0-9_]+)+$/.test(plain)) return false;
  if (/^https?:\/\/\S*$/.test(plain)) return false;
  return /\p{L}/u.test(plain);
}

/**
 * Walks a Bloom source and yields each string literal with the call it is an
 * argument of: the callee written before the innermost open paren, the label of
 * the argument it sits in, and whether it is that call's first argument.
 */
export function* literalsInCalls(source) {
  const frames = []; // { kind: '(' | '{' | '[', callee, label, index }
  let i = 0;
  const n = source.length;
  let line = 1;
  // The last identifier-ish token ending right before a '(' names the callee.
  const calleeBefore = (end) => {
    let j = end;
    while (j > 0 && /[ \t]/.test(source[j - 1])) j -= 1;
    let k = j;
    while (k > 0 && /[\w.]/.test(source[k - 1])) k -= 1;
    return source.slice(k, j);
  };
  while (i < n) {
    const c = source[i];
    if (c === '\n') {
      line += 1;
      i += 1;
      continue;
    }
    if (source.startsWith('//', i)) {
      const end = source.indexOf('\n', i);
      i = end < 0 ? n : end;
      continue;
    }
    if (source.startsWith('/*', i)) {
      const end = source.indexOf('*/', i + 2);
      const stop = end < 0 ? n : end + 2;
      line += source.slice(i, stop).split('\n').length - 1;
      i = stop;
      continue;
    }
    if (source.startsWith('"""', i)) {
      const end = source.indexOf('"""', i + 3);
      const stop = end < 0 ? n : end + 3;
      line += source.slice(i, stop).split('\n').length - 1;
      i = stop;
      continue;
    }
    if (c === '"') {
      const startLine = line;
      let j = i + 1;
      let text = '';
      while (j < n && source[j] !== '"' && source[j] !== '\n') {
        if (source[j] === '\\' && source[j + 1] === '(') {
          // Skip the interpolation, nested parens and strings included.
          let depth = 1;
          j += 2;
          while (j < n && depth > 0) {
            if (source[j] === '(') depth += 1;
            else if (source[j] === ')') depth -= 1;
            else if (source[j] === '"') {
              j += 1;
              while (j < n && source[j] !== '"' && source[j] !== '\n')
                j += source[j] === '\\' ? 2 : 1;
            }
            j += 1;
          }
          continue;
        }
        if (source[j] === '\\') {
          text += source.slice(j, j + 2);
          j += 2;
          continue;
        }
        text += source[j];
        j += 1;
      }
      const frame = frames[frames.length - 1];
      if (frame && frame.kind === '(') {
        // `kind == "video" ? … : …` compares a tag; the literal is not shown.
        const compared =
          /(?:==|!=)\s*$/.test(source.slice(Math.max(0, i - 8), i)) ||
          /^\s*(?:==|!=)/.test(source.slice(j + 1, j + 9));
        yield {
          text: source.slice(i + 1, j),
          shown: text,
          line: startLine,
          callee: frame.callee,
          label: frame.label,
          first: frame.index === 0,
          compared,
        };
      }
      i = j + 1;
      continue;
    }
    if (c === '(') {
      frames.push({ kind: '(', callee: calleeBefore(i), label: null, index: 0 });
    } else if (c === '{' || c === '[') {
      frames.push({ kind: c, callee: '', label: null, index: 0 });
    } else if (c === ')' || c === '}' || c === ']') {
      frames.pop();
    } else if (c === ',') {
      const frame = frames[frames.length - 1];
      if (frame) {
        frame.index += 1;
        frame.label = null;
      }
    } else if (c === ':' && source[i + 1] !== ':') {
      // `label:` opens a labelled argument; a ternary's `:` has no identifier
      // glued before it, or follows a literal or a closing bracket.
      const frame = frames[frames.length - 1];
      if (frame && frame.kind === '(') {
        let k = i;
        while (k > 0 && /\w/.test(source[k - 1])) k -= 1;
        const word = source.slice(k, i);
        const before = source.slice(0, k).trimEnd();
        if (word && /^[A-Za-z_]\w*$/.test(word) && (before.endsWith('(') || before.endsWith(','))) {
          frame.label = word;
        }
      }
    }
    i += 1;
  }
}

/** Why a literal in a call is display text, or null when it is not. */
export function displayReason({ callee, label, first, compared }) {
  if (compared || NON_DISPLAY_CALLS.has(callee)) return null;
  if (label && TEXT_ARGUMENT_LABELS.has(label)) return `${callee || 'a call'}(${label}:)`;
  if (!label && first && POSITIONAL_TEXT_CALLS.has(callee)) return `${callee}(…)`;
  return null;
}

async function collect(directory) {
  const found = [];
  let entries;
  try {
    entries = await readdir(directory, { withFileTypes: true });
  } catch {
    return found;
  }
  for (const entry of entries) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) found.push(...(await collect(path)));
    else if (entry.name.endsWith('.bloom')) found.push(path);
  }
  return found;
}

async function main() {
  const files = [];
  for (const directory of SOURCE_DIRECTORIES)
    files.push(...(await collect(join(frontendRoot, directory))));
  const known = JSON.parse(await readFile(knownPath, 'utf8'));
  const declared = known.files ?? {};
  const failures = [];
  const seenDeclared = new Map(); // file -> Set of declared literals still present
  let scanned = 0;

  for (const path of files.sort()) {
    const file = relative(frontendRoot, path);
    if (EXCLUDED_PATH.test(file) || EXEMPT_FILES.has(file)) continue;
    scanned += 1;
    const source = await readFile(path, 'utf8');
    const allowedHere = new Set(declared[file] ?? []);
    for (const literal of literalsInCalls(source)) {
      const reason = displayReason(literal);
      if (!reason) continue;
      const shown = literal.shown.trim();
      if (!showsWords(shown) || ALLOWED_LITERALS.has(shown)) continue;
      if (ALLOWED_IN_FILE.get(file)?.has(literal.text)) continue;
      if (allowedHere.has(literal.text)) {
        if (!seenDeclared.has(file)) seenDeclared.set(file, new Set());
        seenDeclared.get(file).add(literal.text);
        continue;
      }
      failures.push(
        `packages/frontend/${file}:${literal.line}: "${literal.text}" is written straight into ${reason} — show it through String(localized: "key", defaultValue: "${literal.text}") with the key in every catalog`,
      );
    }
  }

  for (const [file, literals] of Object.entries(declared)) {
    for (const text of literals) {
      if (seenDeclared.get(file)?.has(text)) continue;
      failures.push(
        `scripts/bloom-literals-known.json: "${text}" is declared for ${file} but that file no longer shows it as a literal — delete the line`,
      );
    }
  }

  const minimum = process.env.BLOOM_LITERALS_FIXTURE_FLOORS === '1' ? 1 : 100;
  if (scanned < minimum) {
    failures.push(
      `${scanned} Bloom files scanned is below the ${minimum} floor — the file walk is probably broken`,
    );
  }

  if (failures.length > 0) {
    console.error('Literal UI strings in Bloom views:\n');
    for (const failure of failures) console.error(`- ${failure}`);
    process.exit(1);
  }
  console.log(`Bloom literals: ${scanned} files, no literal UI strings outside the declared list.`);
}

if (import.meta.main) await main();
