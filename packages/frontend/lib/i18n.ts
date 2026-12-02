/**
 * i18n Configuration and Initialization
 * Separated from _layout.tsx for better testability and maintainability
 */

import {
  createInstance,
  type Resource,
  type ResourceKey,
  type i18n as I18nInstance,
} from 'i18next';
import { initReactI18next } from 'react-i18next';

import enUS from '@/locales/en.json';

import { bloomCatalogView, catalogLocale } from './bloomCatalog';
import { preferBloomLocale, registerBloomCatalog } from './bloomLocalization.bloom';
import { DEFAULT_LANGUAGE } from './constants';
import { logger } from '@oxy.so/core/logger';

/**
 * `en-US` is both `DEFAULT_LANGUAGE` and `fallbackLng`, so it is needed on every
 * boot and stays in the initial graph. The other locales are fetched on demand:
 * statically importing every catalog would put every translation of every string into the
 * web app's initial chunk, ~40 KB gzip of which no single user can ever read.
 *
 * Same shape as bluesky-social/social-app 41b374236, which moved its message
 * catalogs (and date-fns locale data, which we do not use) behind `import()`.
 */
const TRANSLATION_LOADERS: Record<string, () => Promise<ResourceKey>> = {
  'es-ES': async () => (await import('@/locales/es.json')).default,
  'it-IT': async () => (await import('@/locales/it.json')).default,
  'ca-ES': async () => (await import('@/locales/ca.json')).default,
  'fr-FR': async () => (await import('@/locales/fr.json')).default,
  'pt-BR': async () => (await import('@/locales/pt.json')).default,
  'de-DE': async () => (await import('@/locales/de.json')).default,
  'ru-RU': async () => (await import('@/locales/ru.json')).default,
  'zh-CN': async () => (await import('@/locales/zh.json')).default,
  'hi-IN': async () => (await import('@/locales/hi.json')).default,
  'ar-SA': async () => (await import('@/locales/ar.json')).default,
  'bn-BD': async () => (await import('@/locales/bn.json')).default,
  'ja-JP': async () => (await import('@/locales/ja.json')).default,
  'id-ID': async () => (await import('@/locales/id.json')).default,
  'tr-TR': async () => (await import('@/locales/tr.json')).default,
};

// One explicit live instance is shared by initialization, React's provider and
// consumers that read the active language outside React.
export const appI18n: I18nInstance = createInstance();
const i18n: I18nInstance = appI18n;

const baseResources: Resource = { 'en-US': { translation: enUS } };

/**
 * Resolves a language's translations, or `null` when the language needs none
 * beyond the statically bundled default. A failed fetch is not fatal — i18next
 * falls back to `DEFAULT_LANGUAGE`.
 */
async function loadTranslation(language: string): Promise<ResourceKey | null> {
  const load = TRANSLATION_LOADERS[language];
  if (!load) return null;

  try {
    return await load();
  } catch (error) {
    logger.error('Failed to load translation bundle', error, { language });
    return null;
  }
}

/**
 * Switches language, fetching its translations first so the new strings are
 * present before the re-render. This is the only supported way to change
 * language — calling i18next's `changeLanguage` directly would switch to a
 * language whose bundle has never been loaded.
 */
export async function setLanguage(language: string): Promise<void> {
  // The SDK supplies the first locale before mounting translated app content.
  let initializedForLanguage = false;
  if (!i18n.isInitialized) {
    await initializeI18n(language);
    initializedForLanguage =
      i18n.language === language && i18n.hasResourceBundle(language, 'translation');
  }
  if (!i18n.hasResourceBundle(language, 'translation')) {
    const translation = await loadTranslation(language);
    if (translation) {
      i18n.addResourceBundle(language, 'translation', translation);
    }
  }

  // Initialization already selected this language and emitted languageChanged.
  // Keep changeLanguage when initialization fell back or the bundle was missing.
  if (!initializedForLanguage) await i18n.changeLanguage(language);
  if (typeof document !== 'undefined') {
    document.documentElement.lang = i18n.resolvedLanguage ?? language;
  }
}

/**
 * Bloom's `String(localized:)` reads the same strings: the one place they are registered with
 * Bloom's runtime. Each translation i18next holds (the boot bundles, then each language
 * `setLanguage` loads) is registered once, as a view that converts a key to Bloom's form the
 * first time Bloom reads it (`./bloomCatalog`), and Bloom follows i18next's language.
 */
const bloomRegistered = new Set<string>();
function syncBloomStrings(): void {
  for (const language of Object.keys(i18n.store?.data ?? {})) {
    const locale = catalogLocale(language);
    const translation = i18n.store.data[language]?.translation;
    if (!translation || bloomRegistered.has(locale)) continue;
    registerBloomCatalog(locale, bloomCatalogView(translation));
    bloomRegistered.add(locale);
  }
  if (i18n.language) preferBloomLocale(i18n.resolvedLanguage ?? i18n.language);
}
i18n.on('initialized', syncBloomStrings);
i18n.on('added', syncBloomStrings);
i18n.on('languageChanged', syncBloomStrings);

/** The provider owns locale selection; boot reads wait for its catalog. */
let resolveLanguageReady: () => void;
const languageReady = new Promise<void>((resolve) => {
  resolveLanguageReady = resolve;
});
export function waitForLanguageReady(): Promise<void> {
  return languageReady;
}

let initializationPromise: Promise<void> | undefined;

export function initializeI18n(language = DEFAULT_LANGUAGE): Promise<void> {
  initializationPromise ??= performInitialization(language).then(() => resolveLanguageReady());
  return initializationPromise;
}

async function performInitialization(initialLanguage: string): Promise<void> {
  try {
    if (i18n.isInitialized) {
      // If already initialized, just change the language
      await setLanguage(initialLanguage);
      return;
    }

    // Resolve the provider-resolved language's translations before init so the first render
    // already has them and never flashes the fallback language.
    const translation = await loadTranslation(initialLanguage);
    const resources: Resource = translation
      ? { ...baseResources, [initialLanguage]: { translation } }
      : baseResources;

    // Initialize i18n with the provider-resolved language
    i18n.use(initReactI18next);
    await i18n.init({
      resources,
      lng: initialLanguage,
      fallbackLng: DEFAULT_LANGUAGE,
      interpolation: { escapeValue: false },
    });
  } catch (error) {
    logger.error('i18n initialization failed', error);
    // Fallback to default initialization
    if (!i18n.isInitialized) {
      try {
        i18n.use(initReactI18next);
        await i18n.init({
          resources: baseResources,
          lng: DEFAULT_LANGUAGE,
          fallbackLng: DEFAULT_LANGUAGE,
          interpolation: { escapeValue: false },
        });
      } catch (fallbackError) {
        logger.error('i18n fallback initialization failed', fallbackError);
        throw fallbackError;
      }
    }
  }
}

export default i18n;
