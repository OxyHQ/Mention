import { describe, expect, it } from 'bun:test';
import { dominantLanguage } from '../services/webshell/prerender';
import { buildDocumentHeadHtml, ogLocale } from '../services/webshell/webShellRenderer';

/**
 * A page's language: a profile's or a hashtag's is the language most of its posts are written
 * in, said as `<html lang>` (the Bloom Worker's `lang` part) and as `og:locale`.
 */
describe('dominantLanguage', () => {
  const posts = (...langs: (string | undefined)[]) => langs.map((lang) => ({ lang }));

  it('is the language most posts say, by its primary subtag', () => {
    expect(dominantLanguage(posts('es', 'es-MX', 'es', 'en'))).toBe('es');
    expect(dominantLanguage(posts('pt-BR', 'pt', 'pt', undefined, undefined))).toBe('pt');
  });

  it('is none for too few posts, a mix, or tags that are no language', () => {
    expect(dominantLanguage(posts('es', 'es'))).toBeUndefined();
    expect(dominantLanguage(posts('es', 'en', 'fr', 'de'))).toBeUndefined();
    expect(dominantLanguage(posts('und', 'zxx1', '', '1'))).toBeUndefined();
    expect(dominantLanguage([])).toBeUndefined();
  });
});

describe('ogLocale', () => {
  it('writes language_TERRITORY', () => {
    expect(ogLocale('es-MX')).toBe('es_MX');
    expect(ogLocale('es')).toBe('es_ES');
    expect(ogLocale('en')).toBe('en_US');
    expect(ogLocale('pt_br')).toBe('pt_BR');
  });

  it('names nothing it cannot', () => {
    expect(ogLocale(undefined)).toBeUndefined();
    expect(ogLocale('xx')).toBeUndefined();
    expect(ogLocale('und')).toBeUndefined();
  });

  it('is in the head of a page that says its language', () => {
    const head = buildDocumentHeadHtml({
      title: 'Ana on Mention',
      description: 'Hola',
      url: 'https://mention.org/@ana',
      type: 'profile',
      lang: 'es',
    });
    expect(head).toContain('property="og:locale" content="es_ES"');
    const none = buildDocumentHeadHtml({
      title: 'Mention',
      description: 'x',
      url: 'https://mention.org/',
      type: 'website',
    });
    expect(none).not.toContain('og:locale');
  });
});
