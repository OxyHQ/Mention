import { normalizeProfileLinks as tsNormalize, supportProviderOf as tsSupport } from '@oxy.so/core';
import { applePodcastCollectionId as tsApple } from '@mention/shared-types/applePodcast';

import {
  applePodcastCollectionId,
  normalizeProfileLinks,
  prettifyUrl,
  profileLinks,
  supportProviderOf,
} from '@/Sources/MentionProfile/ProfileLinkData.bloom';
import { mergeBioAndProfileLinks } from '../mergeBioAndProfileLinks';
import { prettifyUrl as tsPrettify } from '../prettifyUrl';

// MentionProfile's TS-free link pills (the profile on Android) must list the same links, in the same
// order, with the same labels and support platforms as ProfileLinkChips does on the web.
type Link = { id: string; url: string; title?: string; faviconUrl?: string };

const shape = (links: ReadonlyArray<Link>) =>
  links.map((l) => ({
    id: l.id,
    url: l.url,
    title: l.title ?? undefined,
    faviconUrl: l.faviconUrl ?? undefined,
  }));

const urls = [
  'https://patreon.com/nate',
  'https://www.patreon.com/nate/',
  'https://ko-fi.com/x',
  'https://buymeacoffee.com/x',
  'https://github.com/sponsors/nate',
  'https://github.com/nate',
  'https://liberapay.com/x',
  'https://shop.patreon.com/x',
  'https://notpatreon.com/x',
  'http://example.com/',
  'https://www.example.com/a/b/',
  'example.com',
  'https://podcasts.apple.com/us/podcast/the-show/id1234567890',
  'https://podcasts.apple.com/us/podcast/the-show/id1234567890?i=1000',
  'https://podcasts.apple.com/us/podcast/x/id12345678901234567',
  'http://podcasts.apple.com/us/podcast/x/id123',
  'https://podcasts.apple.com/us/podcast/x',
  'not a url',
];

describe('ProfileLinks.bloom against the TypeScript it replaces', () => {
  it.each(urls)('supportProviderOf(%s)', (url) => {
    const ts = tsSupport(url);
    const bloom = supportProviderOf(url);
    expect(bloom ? { id: bloom.id, name: bloom.name } : null).toEqual(ts ? { ...ts } : null);
  });

  it.each(urls)('prettifyUrl(%s)', (url) => {
    expect(prettifyUrl(url)).toBe(tsPrettify(url));
  });

  it.each(urls)('applePodcastCollectionId(%s)', (url) => {
    expect(applePodcastCollectionId(url) ?? null).toBe(tsApple(url));
  });

  const metadata = [
    { url: ' https://a.com ', title: 'A', id: 'x', faviconUrl: 'https://f/a.png' },
    { url: '   ' },
    { url: 'https://b.com', id: '  ' },
    { url: 'https://c.com', description: 'd', image: 'i' },
  ];

  it('normalizes resolved links, else the bare ones', () => {
    expect(shape(normalizeProfileLinks(metadata, ['https://ignored.com']))).toEqual(
      shape(tsNormalize(metadata, ['https://ignored.com'])),
    );
    expect(shape(normalizeProfileLinks([], [' https://z.com', '', 'https://y.com']))).toEqual(
      shape(tsNormalize([], [' https://z.com', '', 'https://y.com'])),
    );
    expect(shape(normalizeProfileLinks(undefined, undefined))).toEqual([]);
  });

  const bios: Array<[string, string | undefined, string[] | undefined]> = [
    ['no bio', undefined, ['https://a.com']],
    ['bio repeats a link', 'see https://a.com/ and www.b.org.', ['https://a.com']],
    ['bio only', 'Shop: https://shop.example.com/x, blog http://blog.example.com', undefined],
    ['same address twice', 'https://x.com https://x.com/ HTTPS://X.COM', undefined],
    ['handles and tags are not links', 'hi @nate #tag $BTC see example.com', undefined],
  ];

  it.each(bios)('merges the bio (%s)', (_, bio, links) => {
    const user = { id: 'u', username: 'n', bio, links };
    expect(shape(profileLinks(user as never))).toEqual(
      shape(mergeBioAndProfileLinks(undefined, links, bio)),
    );
  });
});
