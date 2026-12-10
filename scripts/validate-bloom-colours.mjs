#!/usr/bin/env bun

/**
 * Holds the Bloom app (`packages/frontend`, `.bloom`) to the theme's cascade: a colour comes from the
 * theme in scope, never from the view.
 *
 * The theme (the app's preset and scheme, or a screen's own colour such as a profile's) is set once, at
 * the app's root or on the screen that claims it, and every view under it reads Bloom's colour roles
 * (`.foreground`, `.surface`, `.primary`…), so a preset, a scheme or a profile colour reaches all of it.
 * A colour written into a view (`Color(hex: "#0095F6")`, `"rgb(…)"`) does not follow any of them: it is
 * the same in light and dark, under every preset and on every profile.
 *
 * Allowed, because each is a colour by name rather than a view's paint:
 * - an app colour token (`defineTokens({ color: { live: "#FF4458" } })`), which views read by name;
 * - an illustration's art (`IllustrationColor(hex:, role:)`, tinted by the role in scope);
 * - a shadow (`.textShadow("0 1px 3px rgb(0 0 0 / 0.8)")`, `.shadow(…)`), which is no colour role;
 * - the files in `DATA_FILES`, whose colours are data (the presets' seeds a profile colour resolves to,
 *   the palette a person picks a story's colour from), with the reason beside each.
 *
 * Comments are stripped first, so a comment that quotes the original's `#191919` never fires. Gate
 * rules: a vacuity floor (a walk that stops finding files would report clean forever) and a mutation
 * self-test (`test-validate-bloom-colours.mjs`).
 */

import { readdir, readFile } from 'node:fs/promises';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

/** Overridable so the self-test can point the real validator at a scratch tree. */
const repositoryRoot = process.env.BLOOM_COLOURS_ROOT
  ? resolve(process.env.BLOOM_COLOURS_ROOT)
  : resolve(dirname(fileURLToPath(import.meta.url)), '..');

const APP = 'packages/frontend';
const MINIMUM_FILES = Number(process.env.BLOOM_COLOURS_MINIMUM_FILES ?? 300);

/** Files whose colours are data, not paint: path (from the app) → why. */
const DATA_FILES = new Map([
  [
    'lib/Core/ProfileColor.bloom',
    "the presets' identity seeds, the table a profile's colour resolves to (a placeholder avatar's colour)",
  ],
  [
    'components/StoryMaker/StoryDraft.bloom',
    "the palette a person picks a story's text colour from: content, not chrome",
  ],
]);

/** A literal colour inside a string: `#rgb`…`#rrggbbaa`, or a CSS colour function. */
const LITERAL = /#[0-9a-f]{3,8}\b|\b(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch)\(/i;

/** Blanks `//` comments (keeping offsets and line numbers), leaving strings alone. */
function stripComments(text) {
  let out = '';
  let i = 0;
  let quote = false;
  while (i < text.length) {
    const c = text[i];
    if (quote) {
      out += c;
      if (c === '\\') {
        out += text[i + 1] ?? '';
        i += 2;
        continue;
      }
      if (c === '"' || c === '\n') quote = false;
      i += 1;
      continue;
    }
    if (c === '"') {
      quote = true;
      out += c;
      i += 1;
      continue;
    }
    if (c === '/' && text[i + 1] === '/') {
      while (i < text.length && text[i] !== '\n') {
        out += ' ';
        i += 1;
      }
      continue;
    }
    if (c === '/' && text[i + 1] === '*') {
      while (i < text.length && !(text[i] === '*' && text[i + 1] === '/')) {
        out += text[i] === '\n' ? '\n' : ' ';
        i += 1;
      }
      out += '  ';
      i += 2;
      continue;
    }
    out += c;
    i += 1;
  }
  return out;
}

/** Blanks the arguments of every call to `name(` (balanced parentheses), keeping line numbers. */
function blankCalls(text, name) {
  let out = text;
  const pattern = new RegExp(`${name.replace(/[.()]/g, '\\$&')}\\s*\\(`, 'g');
  for (let m = pattern.exec(out); m; m = pattern.exec(out)) {
    let depth = 1;
    let end = m.index + m[0].length;
    while (end < out.length && depth > 0) {
      if (out[end] === '(') depth += 1;
      else if (out[end] === ')') depth -= 1;
      end += 1;
    }
    const blank = out.slice(m.index, end).replace(/[^\n]/g, ' ');
    out = out.slice(0, m.index) + blank + out.slice(end);
    pattern.lastIndex = m.index + 1;
  }
  return out;
}

/** The offences of one file: `{ line, text }` for each literal colour a view writes. */
export function offences(text) {
  let code = stripComments(text);
  for (const allowed of ['defineTokens', 'IllustrationColor', '.textShadow', '.shadow']) {
    code = blankCalls(code, allowed);
  }
  const found = [];
  const lines = code.split('\n');
  for (const [index, line] of lines.entries()) {
    const strings = line.match(/"(?:[^"\\]|\\.)*"/g) ?? [];
    const literal = strings.some((s) => LITERAL.test(s));
    const channels = /\bColor\(\s*red:\s*[\d.]/.test(line);
    if (literal || channels) found.push({ line: index + 1, text: text.split('\n')[index].trim() });
  }
  return found;
}

async function walk(directory, files = []) {
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name.startsWith('.')) continue;
    const full = join(directory, entry.name);
    if (entry.isDirectory()) await walk(full, files);
    else if (entry.name.endsWith('.bloom') && !entry.name.endsWith('.test.bloom')) files.push(full);
  }
  return files;
}

async function main() {
  const app = join(repositoryRoot, APP);
  const files = await walk(app);
  if (files.length < MINIMUM_FILES) {
    console.error(
      `validate-bloom-colours: found ${files.length} .bloom files under ${APP}, fewer than ${MINIMUM_FILES}: the walk is broken, not the app clean.`,
    );
    process.exit(1);
  }
  const failures = [];
  for (const file of files) {
    const path = relative(app, file);
    if (DATA_FILES.has(path)) continue;
    for (const hit of offences(await readFile(file, 'utf8'))) {
      failures.push(`${APP}/${path}:${hit.line}: ${hit.text}`);
    }
  }
  if (failures.length > 0) {
    console.error(
      [
        "bloom-colours: a view writes a colour instead of reading the theme in scope, so it ignores the scheme, the preset and a profile's colour.",
        'Use a colour role (.foreground, .surface, .primary…), or name it once in defineTokens({ color }) if it is a brand colour.',
        ...failures,
      ].join('\n'),
    );
    process.exit(1);
  }
  console.log(`validate-bloom-colours: ${files.length} .bloom files read the theme in scope.`);
}

if (import.meta.main) await main();
