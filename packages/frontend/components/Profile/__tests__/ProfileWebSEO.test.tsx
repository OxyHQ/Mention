import TestRenderer, { act } from 'react-test-renderer';
import { toElement } from '@oxy.so/bloom-language';
import { ProfileWebSEO } from '../ProfileWebSEO.bloom';

// The profile's head on the web, as `usePersonProfileView`'s `seo` built it: drawn by
// MentionProfile's ProfileScreen through its `seo:` slot.

jest.mock('@/components/SEO', () => ({ SEO: 'SEO' }));
jest.mock('@/config', () => ({ WEB_BASE_URL: 'https://mention.org/' }));
// No server-rendered head: the client's own word (the server's is useProfileSEOPolicy's suite).
jest.mock('@/hooks/useProfileSEOPolicy', () => ({
  useProfileSEOPolicy: (visibility?: string, indexing?: boolean) =>
    jest.requireActual('@/lib/seoHandoff').profileSEOPolicy(visibility, undefined, indexing),
}));

type Props = Parameters<typeof ProfileWebSEO>[0];

function head(props: Partial<Props>) {
  let tree!: TestRenderer.ReactTestRenderer;
  act(() => {
    tree = TestRenderer.create(toElement(ProfileWebSEO(props as Props)));
  });
  return tree.root.findByType('SEO' as never).props as Record<string, unknown>;
}

const nate: Partial<Props> = {
  username: 'nate',
  displayName: 'Nate',
  bio: 'Hello',
  avatarUri: 'https://cloud.oxy.so/a?variant=thumb',
  bannerUri: 'https://cloud.oxy.so/b?variant=w1280',
  kind: 'personal',
  visibility: 'public',
};

describe('ProfileWebSEO', () => {
  it('heads a public profile with its bio, avatar, address and ProfilePage', () => {
    const seo = head(nate);
    expect(seo.title).toBe('Nate (@nate) on Mention');
    expect(seo.description).toBe("View Nate's profile on Mention. Hello");
    expect(seo.image).toBe('https://cloud.oxy.so/a?variant=thumb');
    expect(seo.type).toBe('profile');
    expect(seo.url).toBe('https://mention.org/@nate');
    expect(seo.ready).toBe(true);
    expect(seo.robots).toBe('index,follow');
    expect(seo.jsonLd).toEqual({
      '@context': 'https://schema.org',
      '@type': 'ProfilePage',
      mainEntity: {
        '@type': 'Person',
        name: 'Nate',
        alternateName: '@nate',
        description: 'Hello',
        url: 'https://mention.org/@nate',
        image: 'https://cloud.oxy.so/a?variant=thumb',
      },
    });
  });

  it('falls back to the banner, and names an organization as one', () => {
    const seo = head({ ...nate, avatarUri: undefined, kind: 'organization', bio: '' });
    expect(seo.image).toBe('https://cloud.oxy.so/b?variant=w1280');
    expect(seo.description).toBe("View Nate's profile on Mention. ");
    expect((seo.jsonLd as { mainEntity: Record<string, unknown> }).mainEntity).toMatchObject({
      '@type': 'Organization',
      description: undefined,
      image: undefined,
    });
  });

  it('indexes only the posts tab', () => {
    expect(head({ ...nate, tab: 'media' }).robots).toBe('noindex,follow');
    expect(head({ ...nate, tab: 'posts' }).robots).toBe('index,follow');
  });

  it('keeps an account that opted out of search engines out of the index, details shown', () => {
    const seo = head({ ...nate, searchEngineIndexing: false });
    expect(seo.robots).toBe('noindex,follow');
    expect(seo.description).toBe("View Nate's profile on Mention. Hello");
  });

  it.each(['private', 'followers_only', undefined])(
    'withholds the details of a %s profile',
    (visibility) => {
      const seo = head({ ...nate, visibility });
      expect(seo.title).toBe('Nate (@nate) on Mention');
      expect(seo.description).toBe("View Nate's profile on Mention. ");
      expect(seo.image).toBeUndefined();
      expect(seo.jsonLd).toBeUndefined();
      expect(seo.robots).toBe('noindex,nofollow');
    },
  );

  it('heads a profile that could not be shown as unavailable, never indexed', () => {
    const seo = head({});
    expect(seo).toMatchObject({
      title: 'Profile unavailable',
      description: 'This profile could not be loaded.',
      robots: 'noindex,nofollow',
    });
  });
});
