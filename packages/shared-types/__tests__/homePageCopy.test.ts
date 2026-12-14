import { HOME_PAGE_COPY, HOME_PAGE_VARIANTS, homePageCopy } from '../src/seo';

describe('the homepage copy', () => {
  it('has words for every language the homepage is served in, none of the banned ones', () => {
    expect(HOME_PAGE_COPY.map((copy) => copy.lang)).toEqual(
      HOME_PAGE_VARIANTS.map((variant) => variant.lang),
    );
    expect(homePageCopy('fr').lang).toBe('en');
    expect(JSON.stringify([HOME_PAGE_COPY, HOME_PAGE_VARIANTS])).not.toMatch(
      /open.source|ad-free|no ads/i,
    );
  });
});
