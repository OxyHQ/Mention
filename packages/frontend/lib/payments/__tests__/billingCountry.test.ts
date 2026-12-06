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

  it('region not in COUNTRY_CODES is rejected', () => {
    // 'XX' is not in COUNTRY_CODES
    expect(defaultCountryFrom('en-XX')).toBeNull();
  });
});
