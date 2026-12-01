import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { createInstance, type i18n as I18n } from 'i18next';
import TestRenderer, { act } from 'react-test-renderer';
import { BloomThemeProvider } from '@oxy.so/bloom/theme';
import { toElement } from '@oxy.so/bloom-language';

import { bloomCatalogEntry, bloomCatalogView, toBloomCatalog } from '@/lib/bloomCatalog';
import { preferBloomLocale, registerBloomCatalog } from '@/lib/bloomLocalization.bloom';
import { appI18n, initializeI18n, setLanguage } from '@/lib/i18n';
import { bloomString, LoadingLabel } from '@/test-support/bloom/BloomStringsProbe.bloom';

/**
 * Bloom's `String(localized:)` and i18next's `t()` draw the same text from Mention's catalogs
 * while both are in use (the port's transition): every key of every locale, its `{{x}}`
 * placeholders, and its plural forms over counts that reach every CLDR category the locales
 * use (Arabic's `zero`, `two`, `few` and `many`, Russian's `few` and `many`, the Romance
 * languages' `many`). The generated `Resources/Localizable` holds every key a `.bloom` module localizes.
 */

const LOCALES = join(__dirname, '..', '..', 'locales');
const FILES = readdirSync(LOCALES)
  .filter((f) => f.endsWith('.json'))
  .sort();
const COUNTS = [0, 1, 2, 3, 5, 11, 21, 100, 101, 1000000, 1.5];
const PLURAL = /^(.*)_(zero|one|two|few|many|other)$/;

function flatten(node: unknown, prefix = '', out: Record<string, string> = {}) {
  for (const [key, value] of Object.entries(node as Record<string, unknown>)) {
    const name = prefix ? `${prefix}.${key}` : key;
    if (typeof value === 'string') out[name] = value;
    else flatten(value, name, out);
  }
  return out;
}

/** Each placeholder `{{x}}` given the value `<x>`, for both sides. */
function argsOf(text: string): Record<string, string> {
  const args: Record<string, string> = {};
  for (const [, name] of text.matchAll(/\{\{\s*([\w.]+)\s*\}\}/g)) {
    if (name !== 'count') args[name] = `<${name}>`;
  }
  return args;
}

async function i18nextFor(file: string, translation: unknown): Promise<I18n> {
  const instance = createInstance();
  const language = file.replace(/\.json$/, '');
  await instance.init({
    resources: { [language]: { translation } as never },
    lng: language,
    fallbackLng: false,
    interpolation: { escapeValue: false },
  });
  return instance;
}

describe.each(FILES)('%s', (file) => {
  const translation = JSON.parse(readFileSync(join(LOCALES, file), 'utf8'));
  const language = file.replace(/\.json$/, '');
  const flat = flatten(translation);
  const plurals = new Map<string, string[]>();
  for (const key of Object.keys(flat)) {
    const plural = PLURAL.exec(key);
    if (plural) plurals.set(plural[1], [...(plurals.get(plural[1]) ?? []), key]);
  }
  let t: I18n['t'];

  beforeAll(async () => {
    t = (await i18nextFor(file, translation)).t;
    // What `lib/i18n.ts` registers: a view over i18next's own translation.
    registerBloomCatalog(language, bloomCatalogView(translation));
    preferBloomLocale(language);
  });

  it('reads each key in the form toBloomCatalog writes it', () => {
    const differ: string[] = [];
    for (const [key, form] of Object.entries(toBloomCatalog(translation))) {
      const got = bloomCatalogEntry(translation, key);
      if (!isDeepStrictEqual(got, form))
        differ.push(`${key}: catalog ${JSON.stringify(form)}, view ${JSON.stringify(got)}`);
    }
    expect(differ).toEqual([]);
  });

  it('draws every string as i18next does', () => {
    const differ: string[] = [];
    for (const [key, text] of Object.entries(flat)) {
      if (PLURAL.test(key)) continue;
      const args = argsOf(text);
      // A `{{count}}` outside plural forms is the count as given.
      const count = /\{\{\s*count\s*\}\}/.test(text) ? 7 : undefined;
      const want = String(t(key, (count === undefined ? args : { ...args, count }) as never));
      const got = bloomString(key, args, count);
      if (got !== want)
        differ.push(`${key}: i18next ${JSON.stringify(want)}, Bloom ${JSON.stringify(got)}`);
    }
    expect(differ).toEqual([]);
  });

  it('chooses the plural form i18next does, for a count other than 0', () => {
    const differ: string[] = [];
    for (const [base, keys] of plurals) {
      const args = argsOf(keys.map((k) => flat[k]).join(' '));
      for (const count of COUNTS.filter((c) => c !== 0)) {
        const want = t(base, { ...args, count });
        const got = bloomString(base, args, count);
        if (got !== want)
          differ.push(
            `${base} (${count}): i18next ${JSON.stringify(want)}, Bloom ${JSON.stringify(got)}`,
          );
      }
    }
    expect(differ).toEqual([]);
  });

  // i18next takes `k_zero` for a count of exactly 0 in every language, before the CLDR form.
  it('chooses i18next’s form for a count of 0', () => {
    const differ: string[] = [];
    for (const [base, keys] of plurals) {
      const args = argsOf(keys.map((k) => flat[k]).join(' '));
      const want = t(base, { ...args, count: 0 });
      const got = bloomString(base, args, 0);
      if (got !== want)
        differ.push(`${base}: i18next ${JSON.stringify(want)}, Bloom ${JSON.stringify(got)}`);
    }
    expect(differ).toEqual([]);
  });
});

/** Every `.bloom` module under the app, skipping dependencies and build output. */
function bloomModules(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name.startsWith('.') || entry.name === 'node_modules' || entry.name === 'dist')
      continue;
    const path = join(dir, entry.name);
    if (entry.isDirectory()) bloomModules(path, out);
    else if (entry.name.endsWith('.bloom')) out.push(path);
  }
  return out;
}

describe('Resources/Localizable', () => {
  // bloomc checks a `.bloom` module's `String(localized:)` keys against these catalogs at compile
  // time (B0840, B0842); at run time the strings come from i18next's own resources
  // (`lib/i18n.ts`), held to i18next above. So what must hold is that every key a module
  // localizes is in `locales/` and in each catalog. A string added to or reworded in
  // `locales/` that no module uses does not need the catalogs regenerated
  // (`bun run bloom-catalogs`); a module that starts using one does, and bloomc says so.
  it('holds every key a .bloom module localizes, as locales/ has it', () => {
    const root = join(__dirname, '..', '..');
    const generated = join(root, 'Resources', 'Localizable');
    const used = new Set<string>();
    for (const file of bloomModules(root)) {
      const source = readFileSync(file, 'utf8');
      for (const [, key] of source.matchAll(/String\(localized:\s*"([^"]+)"/g)) {
        // A key built at run time (`"deck.sources.\\(value)"`) is not a catalog key to look up.
        if (!key.includes('\\(')) used.add(key);
      }
    }
    expect(used.size).toBeGreaterThan(0);
    const missing: string[] = [];
    for (const file of FILES) {
      const want = toBloomCatalog(JSON.parse(readFileSync(join(LOCALES, file), 'utf8')));
      const have = JSON.parse(readFileSync(join(generated, file), 'utf8')) as Record<
        string,
        unknown
      >;
      for (const key of used) {
        if (file === 'en.json' && !(key in want)) missing.push(`locales/${file}: ${key}`);
        if (key in want && !(key in have)) missing.push(`Resources/Localizable/${file}: ${key}`);
      }
    }
    expect(missing).toEqual([]);
  });
});

describe('the app language', () => {
  beforeAll(async () => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    await initializeI18n('en-US');
    // What `setLanguage`'s loader adds (Jest's vm has no `import()`, as in i18n.test.ts).
    appI18n.addResourceBundle(
      'es-ES',
      'translation',
      JSON.parse(readFileSync(join(LOCALES, 'es.json'), 'utf8')),
    );
  });

  it('registers each catalog the app loads and follows a switch', async () => {
    expect(bloomString('podcast.loading', {}, undefined)).toBe(appI18n.t('podcast.loading'));
    await setLanguage('es-ES');
    expect(appI18n.t('podcast.loading')).not.toBe('Loading podcast…');
    expect(bloomString('podcast.loading', {}, undefined)).toBe(appI18n.t('podcast.loading'));
    await setLanguage('en-US');
  });

  // A view that looks strings up reads the preferred locale (Bloom's `useLocalization`), so a
  // switch re-draws a mounted label.
  it('re-draws a mounted label when the language switches, without a remount', async () => {
    let renderer!: TestRenderer.ReactTestRenderer;
    act(() => {
      renderer = TestRenderer.create(
        <BloomThemeProvider fonts={false}>{toElement(LoadingLabel())}</BloomThemeProvider>,
      );
    });
    const before = JSON.stringify(renderer.toJSON());
    await act(async () => {
      await setLanguage('es-ES');
    });
    const after = JSON.stringify(renderer.toJSON());
    // Unmounted before the language goes back, so no re-render outlives the test.
    act(() => renderer.unmount());
    await setLanguage('en-US');
    expect(after).not.toBe(before);
  });
});
