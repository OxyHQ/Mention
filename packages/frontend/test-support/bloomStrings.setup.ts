/**
 * Bloom's `String(localized:)` reads the catalogs `lib/i18n.ts` registers in the app. Unit
 * tests mock `react-i18next` (or never boot i18next), so nothing registers them: a `.bloom`
 * module would draw its keys where the TypeScript drew i18next's English. The English catalog
 * is registered here, as the app registers it, before each test file runs.
 */
import { toBloomCatalog } from '@/lib/bloomCatalog';
import { preferBloomLocale, registerBloomCatalog } from '@/lib/bloomLocalization.bloom';
import en from '@/locales/en.json';

registerBloomCatalog('en', toBloomCatalog(en));
preferBloomLocale('en-US');

/**
 * A test that mocks `react-i18next` sees Bloom's strings through that mock, as the app's Bloom
 * strings are i18next's own (`lib/i18n.ts` registers them):
 * - a `t` that reads the English catalog leaves Bloom's English catalog as it is;
 * - a `t` that gives the call's default (`options?.defaultValue ?? key`) leaves Bloom no catalog,
 *   so `String(localized:defaultValue:)` shows the default the TypeScript passed, else the key;
 * - a `t` that draws keys (`(key) => key`) is asked for each key, each `{name}` left for Bloom.
 */
beforeAll(() => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const mocked = require('react-i18next') as Record<string, unknown>;
  if (mocked === jest.requireActual('react-i18next') || typeof mocked.useTranslation !== 'function')
    return;
  const t = (key: string, options?: object): unknown => {
    try {
      return (mocked.useTranslation as () => { t: (k: string, o?: object) => unknown })().t(
        key,
        options,
      );
    } catch {
      return undefined;
    }
  };
  // A key the English catalog has: a `t` that gives text other than the key reads a catalog
  // (one that gives nothing for it, `(key, fallback) => fallback`, reads none).
  const known = 'common.loadMore';
  const read = t(known);
  if (typeof read === 'string' && read !== known) return;
  // `t(key, { defaultValue })`, or i18next's `t(key, 'Default')`: the call's own default.
  if (
    t('__bloom.probe__', { defaultValue: 'default' }) === 'default' ||
    t('__bloom.probe__', 'default' as never) === 'default'
  ) {
    registerBloomCatalog('en', {});
    registerBloomCatalog('en-US', {});
    return;
  }
  // `{{name}}` of the mock's own text is Bloom's `{name}`, filled from the call's arguments.
  const placeholders = new Proxy(
    {},
    { get: (_, name) => (typeof name === 'string' ? `{${name}}` : undefined), has: () => true },
  );
  const translate = (key: string): string | undefined => {
    const text = t(key, placeholders);
    return typeof text === 'string' ? text.replace(/\{\{\s*(\w+)\s*\}\}/g, '{$1}') : undefined;
  };
  registerBloomCatalog(
    'en-US',
    new Proxy({}, { get: (_, key) => (typeof key === 'string' ? translate(key) : undefined) }),
  );
});
