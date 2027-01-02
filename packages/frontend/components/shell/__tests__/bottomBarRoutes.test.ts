import { bottomBarContent, hidesBottomBar } from '../bottomBarRoutes';

describe('hidesBottomBar', () => {
  // The pushed composer: the tab bar and the FAB sat on its footer (#1140).
  it('hides the bar over the pushed composer', () => {
    expect(hidesBottomBar('/compose')).toBe(true);
  });

  // The first-run flow owns its own Back/Next footer: the tab bar and the
  // sign-in invitation stacked under it (the wizard's footer was covered).
  it('hides the invitation over the shareable signup page', () => {
    expect(hidesBottomBar('/signup')).toBe(true);
    expect(
      bottomBarContent({
        promoFits: true,
        pathname: '/signup',
        isAuthenticated: false,
        isAuthResolved: true,
      }),
    ).toBeNull();
  });

  it('hides the bar over the first-run welcome flow', () => {
    expect(hidesBottomBar('/welcome')).toBe(true);
    expect(
      bottomBarContent({
        promoFits: true,
        pathname: '/welcome',
        isAuthenticated: true,
        isAuthResolved: true,
      }),
    ).toBeNull();
    expect(
      bottomBarContent({
        promoFits: true,
        pathname: '/welcome',
        isAuthenticated: false,
        isAuthResolved: true,
      }),
    ).toBeNull();
  });

  it.each([
    '/',
    '/clips',
    '/activity',
    '/you',
    '/aid',
    '/@ai',
    '/write',
    '/composer',
    undefined,
    null,
    '',
  ])('keeps the bar on %p', (pathname) => {
    expect(hidesBottomBar(pathname)).toBe(false);
  });
});

/**
 * The anonymous sign-in invitation is a shell bottom bar too (#1216): inline
 * after the route it rode every change in the page's height down the viewport.
 */
describe('bottomBarContent', () => {
  const base = {
    pathname: '/@nate',
    promoFits: true,
    isAuthenticated: false,
    isAuthResolved: true,
  };

  it('pins the tab bar for a signed-in reader', () => {
    expect(bottomBarContent({ ...base, isAuthenticated: true })).toBe('tabs');
  });

  it('pins the sign-in invitation for a resolved anonymous reader', () => {
    expect(bottomBarContent(base)).toBe('sign-in');
  });

  it.each(['/camera', '/you'])(
    'keeps the pager in charge of %s across session changes',
    (pathname) => {
      for (const promoFits of [true, false]) {
        const route = { ...base, pathname, promoFits };
        expect(bottomBarContent({ ...route, isAuthResolved: false })).toBe('tabs');
        expect(bottomBarContent(route)).toBe('tabs');
        expect(bottomBarContent({ ...route, isAuthenticated: true })).toBe('tabs');
      }
    },
  );

  it.each(['/watch/post/0', '/watch', '/', '/search'])(
    'keeps navigation usable in a short %s window',
    (pathname) => {
      const short = { ...base, pathname, promoFits: false };
      expect(bottomBarContent(short)).toBe('tabs');
      expect(bottomBarContent({ ...short, isAuthResolved: false })).toBeNull();
      expect(bottomBarContent({ ...short, promoFits: true })).toBe('sign-in');
    },
  );

  it('shows no invitation while the session is still resolving', () => {
    expect(bottomBarContent({ ...base, isAuthResolved: false })).toBeNull();
  });

  it('draws nothing on the full-screen composer, signed in or not', () => {
    expect(bottomBarContent({ ...base, pathname: '/compose' })).toBeNull();
    expect(bottomBarContent({ ...base, pathname: '/compose', isAuthenticated: true })).toBeNull();
  });
});

it.each([true, false])(
  'keeps immersive Videos navigation while anonymous auth is resolved=%s',
  (isAuthResolved) => {
    expect(
      bottomBarContent({
        promoFits: true,
        pathname: '/clips',
        isAuthenticated: false,
        isAuthResolved,
      }),
    ).toBe('tabs');
  },
);

it.each(['/write', '/clips/abc', '/clips/abc/0'])('lets the immersive pager own %s', (pathname) => {
  expect(
    bottomBarContent({ pathname, isAuthenticated: false, isAuthResolved: true, promoFits: true }),
  ).toBe('tabs');
});
it('keeps the upload screen free of additional navigation and sign-in controls', () => {
  expect(hidesBottomBar('/video-upload')).toBe(true);
});
