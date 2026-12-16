import { readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'bun:test';
import {
  HOME_PAGE_VARIANTS,
  INTERFACE_LANGUAGES,
  interfaceLanguageOf,
} from '@mention/shared-types/seo';

const locales = join(__dirname, '../../../frontend/locales');

describe('the languages `?hl=` can name', () => {
  it('are the catalogs the app ships, so a new language is asked for the day it is added', () => {
    const shipped = readdirSync(locales)
      .filter((file) => file.endsWith('.json'))
      .map((file) => file.slice(0, -'.json'.length))
      .sort();
    expect([...INTERFACE_LANGUAGES].sort()).toEqual(shipped);
  });

  it('include every language the homepage has copy in', () => {
    for (const variant of HOME_PAGE_VARIANTS) {
      expect(INTERFACE_LANGUAGES).toContain(variant.lang);
    }
  });

  it('are named by their code or a regional tag of it, in any case, and by nothing else', () => {
    expect(interfaceLanguageOf('fr')).toBe('fr');
    expect(interfaceLanguageOf('ZH')).toBe('zh');
    expect(interfaceLanguageOf('pt-BR')).toBe('pt');
    expect(interfaceLanguageOf('zh_Hans')).toBe('zh');
    expect(interfaceLanguageOf('xx')).toBeUndefined();
    expect(interfaceLanguageOf('')).toBeUndefined();
    expect(interfaceLanguageOf(['fr'])).toBeUndefined();
    expect(interfaceLanguageOf(undefined)).toBeUndefined();
  });
});
