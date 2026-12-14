import { describe, expect, it } from 'bun:test';
import { canonicalRequestUrl } from '../services/webshell/canonicalRequestUrl';

describe('canonicalRequestUrl', () => {
  it.each([
    ['/%40user%40server', '/@user@server'],
    ['/@user%40server', '/@user@server'],
    ['/@user%40server/media', '/@user@server/media'],
    ['/@user%40server?x=1', '/@user@server?x=1'],
    ['/@user%40SERVER', '/@user@server'],
    ['/@User%2540server/', '/@user%2540server'],
    ['/%40user%40server/', '/@user@server'],
    ['/@Hukl@Chaos.Social', '/@hukl@chaos.social'],
    ['/@Elixyr/', '/@elixyr'],
    ['/@Elixyr', '/@elixyr'],
    ['/@Nate/replies?x=A%2Bb', '/@nate/replies?x=A%2Bb'],
    ['/@Nate@Mention.Org/media', '/@nate@mention.org/media'],
    // Only the handle: what follows it may name a thing by a case-bearing id.
    ['/@Nate/lane/AbC', '/@nate/lane/AbC'],
    ['/@Hukl@chaos.social/', '/@hukl@chaos.social'],
    ['/@Hukl@chaos.social/media?tab=1', '/@hukl@chaos.social/media?tab=1'],
    ['/explore/', '/explore'],
    ['/explore//', '/explore'],
    ['/explore/?q=a%20b', '/explore?q=a%20b'],
    ['/p/abc/', '/p/abc'],
    ['/hashtag/Mediatek', '/hashtag/mediatek'],
    ['/hashtag/Mediatek/', '/hashtag/mediatek'],
    ['/hashtag/%23Foo', '/hashtag/foo'],
    // No page answers `/notifications` (a real 404): only the generic rules touch it.
    ['/notifications/', '/notifications'],
    ['/notifications?utm_source=x', '/notifications'],
    ['/watch/abc?mediaIndex=0', '/watch/abc'],
    ['/watch/abc?mediaIndex=0&t=5', '/watch/abc?t=5'],
    ['/@nate?utm_source=x&tab=media&fbclid=abc', '/@nate?tab=media'],
    ['/p/1?utm_medium=social', '/p/1'],
    // The retired `/mention?uri=`: the account's own page, when the link names it.
    ['/mention?uri=https%3A%2F%2Fx.com%2Fbots', '/@bots@x.com'],
    ['/mention?uri=https%3A%2F%2Fx.com%2FSawyerMerritt&utm_source=x', '/@sawyermerritt@x.com'],
    ['/mention/?uri=https%3A%2F%2Fmastodon.social%2F%40Ana', '/@ana@mastodon.social'],
    ['/mention?uri=https%3A%2F%2Fbird.makeup%2Fusers%2Fbots', '/@bots@x.com'],
    // One hop for every deviation at once.
    ['/%40Hukl%40Chaos.Social/?utm_source=x&a=1', '/@hukl@chaos.social?a=1'],
  ])('%s -> %s', (from, to) => {
    expect(canonicalRequestUrl(from)).toBe(to);
    // A fixed point: the target answers null, so no rule pair can loop.
    expect(canonicalRequestUrl(to)).toBeNull();
  });

  it.each([
    '/',
    '/?q=1',
    '/explore',
    '/@nate',
    '/@elixyr',
    '/@elixyr/lane/AbC',
    '/@alice@remote.example/media',
    '/p/abc',
    '/hashtag/mediatek',
    '/hashtag/caf%C3%A9',
    '/watch/abc',
    '/watch/abc?t=5',
    '/activity',
    '/notifications',
    '/search?q=a%20b',
    '/p/abc?x=a+b',
    // A `/mention?uri=` whose link names no account: no page, left to the route policy's 404.
    '/mention?uri=https%3A%2F%2Fhost.example%2Fusers%2F1234',
    '/mention',
  ])('leaves %s alone', (url) => {
    expect(canonicalRequestUrl(url)).toBeNull();
  });

  it('leaves federation, media and build output paths as written', () => {
    for (const url of [
      '/ap/users/nate/',
      '/ap/users/a%40b',
      '/.well-known/webfinger?resource=acct%3Aa%40b',
      '/nodeinfo/2.1/',
      '/xrpc/com.atproto.sync.getRepo/',
      '/media/a%40b/',
      '/_expo/static/js/web/a%40b.js',
    ]) {
      expect(canonicalRequestUrl(url)).toBeNull();
    }
  });

  it('keeps the query byte for byte unless a parameter goes', () => {
    expect(canonicalRequestUrl('/%40a%40b?x=a+b&y=%40')).toBe('/@a@b?x=a+b&y=%40');
  });

  it('never treats a protocol-relative path as a page', () => {
    expect(canonicalRequestUrl('//evil.example/%40x')).toBeNull();
  });

  it('exempts only the exact legal paths, not /terms-x or /privacyfoo', () => {
    // Exact paths must return null so the redirect route sees them as written.
    for (const p of [
      '/terms',
      '/terms/',
      '/privacy',
      '/privacy/',
      '/health-privacy',
      '/health-privacy/',
      '/trust.php',
    ]) {
      expect(canonicalRequestUrl(p)).toBeNull();
    }
    // Similar-looking paths are still canonicalised — the exemption is exact,
    // not a prefix match. Trailing-slash deviations on these paths are still
    // normalised even though they contain the word "terms" or "privacy".
    expect(canonicalRequestUrl('/terms-x/')).toBe('/terms-x');
    expect(canonicalRequestUrl('/privacyfoo/')).toBe('/privacyfoo');
    expect(canonicalRequestUrl('/health-privacy-x/')).toBe('/health-privacy-x');
    expect(canonicalRequestUrl('/terms/foo/')).toBe('/terms/foo');
  });
});
