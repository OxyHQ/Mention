import { createInstance, type i18n } from 'i18next';

/** Keep the provider and boot barrier alive when Metro replaces a translation catalog. */
export const appI18n: i18n = createInstance();

/** The provider owns locale selection; boot reads wait for its catalog. */
let resolveLanguageReady: () => void;
const languageReady = new Promise<void>((resolve) => {
  resolveLanguageReady = resolve;
});
export function waitForLanguageReady(): Promise<void> {
  return languageReady;
}

export function markLanguageReady(): void {
  resolveLanguageReady();
}
