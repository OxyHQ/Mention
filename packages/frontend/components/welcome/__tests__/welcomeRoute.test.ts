import { welcomeDestination, welcomeReturnPath } from '../welcomeRoute';

describe('Welcome page links', () => {
  it.each([
    ['/explore', '?q=tea%20%26%20coffee&tab=people', '#top'],
    ['/p/../explore', '?media=https%3A%2F%2Fmedia.example%2Fp%2F..%2Fwelcome%3Fx%3Dy', '#welcome'],
    ['/watch/clip/2', '?media=https%3A%2F%2Fmedia.example%2Fa%252Fb%3Fa%3D1%26b%3D2', '#t=7'],
    ['/', '?tag=a%2Bb&tag=c%23d', '#posts'],
    ['/p/abc', '?text=%F0%9F%8C%B1&value=100%25', ''],
  ])('keeps the query and fragment of %s in both directions', (pathname, search, hash) => {
    const original = pathname + search + hash;
    const next = welcomeReturnPath(pathname, { pathname, search, hash });
    expect(next).toBe(original);
    const parsed = new URLSearchParams({ next }).get('next');
    expect(welcomeDestination(parsed)).toBe(original);
  });

  it('does not copy browser parameters across navigations or onto native paths', () => {
    expect(
      welcomeReturnPath('/p/current', { pathname: '/search', search: '?q=old', hash: '#a' }),
    ).toBe('/p/current');
    expect(welcomeReturnPath('/p/current')).toBe('/p/current');
  });

  it.each([
    'https://other.example/',
    '//other.example',
    '/\\other.example',
    '/%2Fother.example',
    '/%5cother.example',
    '/%09/other.example',
    '/%00test',
    '/explore?q=%ZZ',
    '/watch/%F0%9F',
    '/p/%EF%BF%BD',
    '/welcome',
    '/welcome/?next=%2F',
    '/./welcome',
    '/p/../welcome?next=%2Fwatch#top',
    '/p/%2E%2e/welcome/',
    '/p/..//external.example',
    '',
    undefined,
  ])('rejects malformed, external or recursive targets (%p)', (target) => {
    expect(welcomeDestination(target)).toBe('/');
  });

  it('rejects duplicate next parameters', () => {
    expect(welcomeDestination(['/a', '/b'])).toBe('/');
  });
});
