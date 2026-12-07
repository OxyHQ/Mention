import { defaultCountryFrom } from '../billingCountry';

describe('defaultCountryFrom', () => {
  it('en-US -> US', () => {
    expect(defaultCountryFrom('en-US')).toBe('US');
  });

  it('es-ES -> ES', () => {
    expect(defaultCountryFrom('es-ES')).toBe('ES');
  });

  it('en -> null (no region)', () => {
    expect(defaultCountryFrom('en')).toBeNull();
  });

  it('en-ZZ -> null (not a valid country)', () => {
    expect(defaultCountryFrom('en-ZZ')).toBeNull();
  });

  it('pt-BR -> BR', () => {
    expect(defaultCountryFrom('pt-BR')).toBe('BR');
  });

  it('en-JE -> JE (Channel Islands are valid)', () => {
    expect(defaultCountryFrom('en-JE')).toBe('JE');
  });

  it('en-GB -> GB', () => {
    expect(defaultCountryFrom('en-GB')).toBe('GB');
  });

  it('en-gb -> GB (lowercase region normalized)', () => {
    expect(defaultCountryFrom('en-gb')).toBe('GB');
  });

  it('zh-Hant-TW -> TW (script subtag, last segment is region)', () => {
    expect(defaultCountryFrom('zh-Hant-TW')).toBe('TW');
  });

  it('ca-ES -> ES (Catalan locale, region is Spain)', () => {
    expect(defaultCountryFrom('ca-ES')).toBe('ES');
  });

  it('es_MX -> MX (underscore separator)', () => {
    expect(defaultCountryFrom('es_MX')).toBe('MX');
  });

  it('en-ZZ -> null (region not a valid country)', () => {
    expect(defaultCountryFrom('en-ZZ')).toBeNull();
  });

  // Language-only tags must NOT resolve to their own country codes.
  it.each(['es', 'ca', 'de', 'fr', 'it', 'pt', 'id', 'tr', 'ru', 'zh', 'ja', 'en'])(
    '%s (language-only) returns null',
    (tag) => {
      expect(defaultCountryFrom(tag)).toBeNull();
    },
  );

  it('region not in COUNTRY_CODES is rejected', () => {
    // 'XX' is not in COUNTRY_CODES
    expect(defaultCountryFrom('en-XX')).toBeNull();
  });
});
