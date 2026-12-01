import { accountEntryDestination, safeReturnTo } from '../accountEntryRoute';

describe('safeReturnTo', () => {
  it('follows a path of this app, with its query and fragment', () => {
    expect(safeReturnTo('/insights')).toBe('/insights');
    expect(safeReturnTo('/settings/fediverse/transparency?from=menu#list')).toBe(
      '/settings/fediverse/transparency?from=menu#list',
    );
    expect(safeReturnTo('/@alice')).toBe('/@alice');
  });

  it('never follows another site', () => {
    for (const raw of [
      'https://evil.example/x',
      '//evil.example/x',
      '/\\evil.example',
      '\\\\evil.example',
      'javascript:alert(1)',
      'insights',
      '/\u0000x',
      '/\tx',
      `/${'a'.repeat(2048)}`,
    ]) {
      expect(safeReturnTo(raw)).toBeNull();
    }
    expect(safeReturnTo(undefined)).toBeNull();
    expect(safeReturnTo('')).toBeNull();
  });

  it('never loops back into the account routes', () => {
    expect(safeReturnTo('/signin')).toBeNull();
    expect(safeReturnTo('/signup/?returnTo=/x')).toBeNull();
  });
});

describe('accountEntryDestination', () => {
  it('is Home with the campaign query when no page is named', () => {
    expect(accountEntryDestination({ utm_source: 'ads', fbclid: 'click', ref: 'x' })).toBe(
      '/?fbclid=click&utm_source=ads',
    );
    expect(accountEntryDestination({ returnTo: '//evil.example' })).toBe('/');
  });

  it('is the named page, carrying the campaign query it does not name itself', () => {
    expect(
      accountEntryDestination({
        returnTo: '/insights?tab=overview',
        utm_source: 'ads',
        lang: 'es',
      }),
    ).toBe('/insights?tab=overview&lang=es&utm_source=ads');
    expect(accountEntryDestination({ returnTo: '/insights?lang=fr', lang: 'es' })).toBe(
      '/insights?lang=fr',
    );
    expect(accountEntryDestination({ returnTo: ['/insights', '/other'] })).toBe('/insights');
  });
});
