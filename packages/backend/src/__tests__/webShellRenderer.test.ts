import { resolve } from 'node:path';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { config } from '../config';
import { describe, it, expect } from 'bun:test';
import { cutAtWord } from '../services/webshell/webShellRenderer';
import type { HydratedPost } from '@mention/shared-types';
import {
  escapeHtml,
  buildOgMetaHtml,
  buildDocumentHeadHtml,
  renderShellWithOg,
  mapHomepageOg,
  mapProfileOg,
  profilePageLayout,
  lcpPreloadHtml,
  mapPostOg,
  mapReplyComment,
  type OgData,
  type PostOgSafety,
} from '../services/webshell/webShellRenderer';

const SHELL =
  '<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><title>Mention</title>' +
  '<link rel="icon" href="/favicon.ico" /></head><body><div id="root"></div>' +
  '<script src="/_expo/static/js/web/entry.js" defer></script></body></html>';

describe('escapeHtml', () => {
  it('escapes the dangerous set (& < > ")', () => {
    expect(escapeHtml('a & b < c > d "e"')).toBe('a &amp; b &lt; c &gt; d &quot;e&quot;');
  });

  it('does not escape safe characters', () => {
    expect(escapeHtml("O'Brien — 5$")).toBe("O'Brien — 5$");
  });
});

describe('buildDocumentHeadHtml (the Bloom document origin)', () => {
  const og: OgData = {
    title: 'Nate on Mention: "hi" <b>',
    description: 'hi',
    url: 'https://mention.org/p/1',
    type: 'article',
    robots: 'index,follow',
    jsonLd: { '@type': 'SocialMediaPosting', text: '</script>' },
  };

  it('is the title and the meta block the HTML document gets, each tag marked for Bloom', () => {
    const head = buildDocumentHeadHtml(og);
    expect(
      head.startsWith(
        '<title data-mention-seo="true" data-bloom-head="server">Nate on Mention: &quot;hi&quot; &lt;b&gt;</title>',
      ),
    ).toBe(true);
    const unmarked = head.replace(/ data-bloom-head="server"/g, '');
    expect(unmarked).toBe(
      `<title data-mention-seo="true">${escapeHtml(og.title)}</title>${buildOgMetaHtml(og)}`,
    );
    // Every tag the HTML document marks as the page's own is the server's to Bloom.
    const tags = head.match(/<(title|meta|link|script)\b[^>]*>/gi) ?? [];
    expect(tags.length).toBeGreaterThan(5);
    for (const tag of tags) expect(tag).toContain('data-bloom-head="server"');
    expect(head).toContain(
      '<link data-mention-seo="true" data-bloom-head="server" rel="canonical" href="https://mention.org/p/1">',
    );
    expect(head).toContain('\\u003c/script>');
  });
});

describe('buildOgMetaHtml', () => {
  const og: OgData = {
    title: 'Nate (@nate) on Mention',
    description: 'hello <world> & "friends"',
    image: 'https://cloud.oxy.so/abc?variant=thumb',
    url: 'https://mention.earth/@nate',
    type: 'profile',
  };

  it('emits all OG/Twitter tags with escaped values', () => {
    const html = buildOgMetaHtml(og);
    expect(html).toContain('<meta data-mention-seo="true" property="og:type" content="profile">');
    expect(html).toContain(
      '<meta data-mention-seo="true" property="og:site_name" content="Mention">',
    );
    expect(html).toContain(
      '<meta data-mention-seo="true" property="og:url" content="https://mention.earth/@nate">',
    );
    expect(html).toContain(
      '<meta data-mention-seo="true" property="og:title" content="Nate (@nate) on Mention">',
    );
    expect(html).toContain(
      '<meta data-mention-seo="true" name="twitter:card" content="summary_large_image">',
    );
    // description is escaped everywhere it appears
    expect(html).toContain('content="hello &lt;world&gt; &amp; &quot;friends&quot;"');
    expect(html).not.toContain('hello <world>');
  });

  it("shares the page's own image, else the brand's", () => {
    const withImage = buildOgMetaHtml(og);
    expect(withImage).toContain(
      '<meta data-mention-seo="true" property="og:image" content="https://cloud.oxy.so/abc?variant=thumb">',
    );
    expect(withImage).toContain(
      '<meta data-mention-seo="true" name="twitter:image" content="https://cloud.oxy.so/abc?variant=thumb">',
    );

    const noImage = buildOgMetaHtml({ ...og, image: undefined });
    expect(noImage).toContain(`property="og:image" content="${config.web.origin}/og-image.jpg"`);
    expect(noImage).toContain('property="og:image:width" content="1200"');
    expect(noImage).toContain('name="twitter:card" content="summary_large_image"');
  });
});

describe('renderShellWithOg', () => {
  const og: OgData = {
    title: 'Nate (@nate) on Mention',
    description: 'bio',
    url: 'https://mention.earth/@nate',
    type: 'profile',
  };

  it('replaces the existing <title data-mention-seo="true"> and injects the meta before </head>', () => {
    const html = renderShellWithOg(SHELL, og);
    expect(html).toContain('<title data-mention-seo="true">Nate (@nate) on Mention</title>');
    expect(html).not.toContain('<title>Mention</title>');
    // the whole OG block is injected inside <head>, ending right before </head>
    expect(html).toContain(
      '<meta data-mention-seo="true" property="og:title" content="Nate (@nate) on Mention">',
    );
    expect(html).toContain('<meta data-mention-seo="true" name="description" content="bio">');
    expect(html).toContain(
      '<link data-mention-seo="true" rel="canonical" href="https://mention.earth/@nate">',
    );
    expect(html.indexOf('og:title')).toBeLessThan(html.indexOf('</head>'));
    // exactly one title tag remains
    expect(html.match(/<title data-mention-seo="true">/g)?.length).toBe(1);
  });

  it('returns the shell verbatim when og is null', () => {
    expect(renderShellWithOg(SHELL, null)).toBe(SHELL);
  });

  it('does not treat a $ in the title as a replace back-reference', () => {
    const html = renderShellWithOg(SHELL, { ...og, title: 'Deal $5 & $1' });
    expect(html).toContain('<title data-mention-seo="true">Deal $5 &amp; $1</title>');
  });

  it('leaves the SPA root empty when no public content is supplied', () => {
    const html = renderShellWithOg(SHELL, og);

    expect(html).toContain('<div id="root"></div>');
    expect(html).not.toContain('data-mention-seo-fallback');
  });
});

describe('mapProfileOg: what the page is, from the account type Oxy gives it', () => {
  const mainEntityType = (data: Parameters<typeof mapProfileOg>[0]) =>
    (mapProfileOg(data)?.jsonLd as { mainEntity: { '@type': string } }).mainEntity['@type'];

  it('is a schema.org Organization for an organization account and a Person for a person', () => {
    expect(mainEntityType({ username: 'acme', accountType: 'organization' })).toBe('Organization');
    expect(mainEntityType({ username: 'ada', accountType: 'person' })).toBe('Person');
  });

  it('follows the account type over the kind when Oxy states both', () => {
    expect(mainEntityType({ username: 'ada', kind: 'organization', accountType: 'person' })).toBe(
      'Person',
    );
  });

  it('describes the profile as Mention shows it (the effective profile Oxy returned)', () => {
    const og = mapProfileOg({
      username: 'acme',
      name: { displayName: 'Acme at Mention' },
      bio: 'Mention bio',
      links: ['https://mention.example'],
      accountType: 'organization',
    });
    expect(og?.title).toBe('Acme at Mention (@acme) on Mention');
    expect(og?.description).toBe('Mention bio');
    const entity = (og?.jsonLd as { mainEntity: Record<string, unknown> }).mainEntity;
    expect(entity).toMatchObject({
      '@type': 'Organization',
      name: 'Acme at Mention',
      description: 'Mention bio',
      sameAs: ['https://mention.example'],
    });
  });

  it('keeps reading the kind for an account whose type Oxy did not say', () => {
    expect(mainEntityType({ username: 'acme', kind: 'organization' })).toBe('Organization');
    expect(mainEntityType({ username: 'ada' })).toBe('Person');
  });
});

describe('mapProfileOg', () => {
  it('builds the display-name title and profile url', () => {
    const og = mapProfileOg({ username: 'nate', name: { displayName: 'Nate' }, bio: 'hi there' });
    expect(og).not.toBeNull();
    expect(og?.title).toBe('Nate (@nate) on Mention');
    expect(og?.description).toBe('hi there');
    expect(og?.url).toBe('https://mention.earth/@nate');
    expect(og?.type).toBe('profile');
    expect(og?.jsonLd).toMatchObject({ '@type': 'ProfilePage' });
  });

  it('falls back to the handle title when there is no display name', () => {
    expect(mapProfileOg({ username: 'nate' })?.title).toBe('@nate on Mention');
  });

  it('writes the canonical URL and every handle in the page lowercase', () => {
    const og = mapProfileOg({ username: 'Elixyr' });
    expect(og?.url).toBe('https://mention.earth/@elixyr');
    expect(og?.title).toBe('@elixyr on Mention');
    expect(JSON.stringify(og?.jsonLd)).not.toContain('Elixyr');
  });

  it('proxies an absolute avatar URL and resolves a bare file id via the CDN helper', () => {
    // It used to pass the absolute URL through, and an absolute avatar is what a
    // FEDERATED account has — so the card told every crawler, Slack and WhatsApp
    // to fetch the image from the remote instance's own media host. Nothing
    // outside Oxy is asked for bytes on our behalf.
    expect(mapProfileOg({ username: 'a', avatar: 'https://remote.example/x.png' })?.image).toBe(
      'http://localhost:4110/media/proxy?url=https%3A%2F%2Fremote.example%2Fx.png&variant=w320',
    );
    // `w320`, the app's card-size image variant, not the CDN's own `thumb`: the
    // card now asks in ONE vocabulary for both branches, which is what stopped
    // the proxied branch and the CDN branch needing two different constants.
    expect(mapProfileOg({ username: 'a', avatar: 'file123' })?.image).toBe(
      'https://cloud.oxy.so/file123?variant=w320',
    );
  });

  it('omits the image when there is no avatar', () => {
    expect(mapProfileOg({ username: 'a' })?.image).toBeUndefined();
  });

  it('encodes an avatar URL it serves as it stands', () => {
    expect(mapProfileOg({ username: 'a', avatar: 'https://api.oxy.so/a b.png' })?.image).toBe(
      'https://api.oxy.so/a%20b.png',
    );
  });

  // Search Console rejects `mainEntity.image` that is not a real URL.
  it.each([
    ['blank', '   '],
    ['a data URI', 'data:image/png;base64,AAAA'],
    ['a relative path', '/avatars/a.png'],
    ['protocol-relative', '//remote.example/a.png'],
    ['another scheme', 'at://did:plc:x/avatar'],
    ['a malformed URL', 'https://remote example/a.png'],
    // The Oxy API's own URLs are served as they stand, so their scheme is checked.
    ['plain http on the Oxy API', 'http://api.oxy.so/a.png'],
  ])('names no image for an avatar that is %s', (_label, avatar) => {
    const og = mapProfileOg({ username: 'a', avatar });
    expect(og?.image).toBeUndefined();
    expect(JSON.stringify(og?.jsonLd)).not.toContain('"image"');
  });

  it('returns null for an unknown handle (no username)', () => {
    expect(mapProfileOg(null)).toBeNull();
    expect(mapProfileOg({})).toBeNull();
  });

  it('prefers bio over description and trims', () => {
    expect(mapProfileOg({ username: 'a', bio: '  b  ', description: 'd' })?.description).toBe('b');
    expect(mapProfileOg({ username: 'a', description: '  d  ' })?.description).toBe('d');
  });

  it('never leaves a profile without a description', () => {
    const og = mapProfileOg({ username: 'nate', name: { displayName: 'Nate' } });
    expect(og?.description).toBe('Nate (@nate) is on Mention. See their posts, replies and media.');
    // The fallback is a snippet, not something the person wrote about themselves.
    expect((og?.jsonLd?.mainEntity as Record<string, unknown>).description).toBeUndefined();
    expect(mapProfileOg({ username: 'nate' })?.description).toBe(
      '@nate is on Mention. See their posts, replies and media.',
    );
  });

  it("keeps a federated handle's @ literal in every URL it names", () => {
    const og = mapProfileOg({ username: 'gargron@mastodon.social' });
    expect(og?.url).toBe('https://mention.earth/@gargron@mastodon.social');
    expect(og?.jsonLd).toMatchObject({
      url: 'https://mention.earth/@gargron@mastodon.social',
      mainEntity: { url: 'https://mention.earth/@gargron@mastodon.social' },
    });
    // A channel's page is at `/@<handle>` too: the `/c/` family is retired.
    expect(mapProfileOg({ username: 'news@example.org', kind: 'channel' })?.url).toBe(
      'https://mention.earth/@news@example.org',
    );
    // A REMOTE channel (PeerTube) is an ordinary remote profile.
    expect(
      mapProfileOg({ username: 'videos@peertube.example', kind: 'channel', isFederated: true })
        ?.url,
    ).toBe('https://mention.earth/@videos@peertube.example');
    // Everything else a path segment cannot carry is still encoded.
    expect(mapProfileOg({ username: 'a/b?c#d' })?.url).toBe('https://mention.earth/@a%2Fb%3Fc%23d');
  });

  it("presents a publication's page as an Organization, still a ProfilePage", () => {
    const entity = (og: ReturnType<typeof mapProfileOg>) =>
      (og?.jsonLd?.mainEntity as Record<string, unknown>)['@type'];
    // A personal account its owner laid out as a publication.
    const chosen = mapProfileOg(
      { username: 'nate', kind: 'personal' },
      { profileLayout: 'publication' },
    );
    expect(chosen?.jsonLd).toMatchObject({ '@type': 'ProfilePage' });
    expect(entity(chosen)).toBe('Organization');
    expect(entity(mapProfileOg({ username: 'nate', kind: 'personal' }))).toBe('Person');
    // A channel lives at `/@<handle>`; it is an Organization by its kind, whatever its layout.
    const channel = mapProfileOg({ username: 'news', kind: 'channel' });
    expect(channel?.url).toBe('https://mention.earth/@news');
    expect(entity(channel)).toBe('Organization');
  });

  it("resolves a page's layout from the owner's choice, else standard but for a former channel", () => {
    expect(profilePageLayout({ username: 'acme', kind: 'organization' })).toBe('standard');
    expect(profilePageLayout({ username: 'news', kind: 'channel' })).toBe('publication');
    expect(
      profilePageLayout({ username: 'news', kind: 'channel' }, { profileLayout: 'standard' }),
    ).toBe('standard');
    expect(
      profilePageLayout({ username: 'news', kind: 'channel' }, { profileLayout: 'publication' }),
    ).toBe('publication');
    expect(profilePageLayout({ username: 'nate', kind: 'personal' })).toBe('standard');
    expect(
      profilePageLayout({ username: 'acme', kind: 'organization' }, { profileLayout: 'standard' }),
    ).toBe('standard');
    expect(
      profilePageLayout({ username: 'nate', kind: 'personal' }, { profileLayout: 'publication' }),
    ).toBe('publication');
    // A remote account mirrors another server's page: always standard.
    expect(profilePageLayout({ username: 'a@b.social' }, { profileLayout: 'publication' })).toBe(
      'standard',
    );
  });

  it('declares a large card with the profile username', () => {
    const html = buildOgMetaHtml(mapProfileOg({ username: 'nate', avatar: 'file123' }) as OgData);
    expect(html).toContain('name="twitter:card" content="summary_large_image"');
    expect(html).toContain('property="profile:username" content="nate"');
  });

  it('describes a local account with its Oxy graph and Mention post count', () => {
    const og = mapProfileOg(
      {
        id: 'u1',
        username: 'nate',
        name: { displayName: 'Nate' },
        createdAt: '2024-01-02T00:00:00.000Z',
        links: ['https://nate.example', 'javascript:alert(1)'],
        _count: { followers: 12, following: 3 },
      },
      { postsCount: 40 },
    );
    expect(og?.jsonLd).toMatchObject({
      '@type': 'ProfilePage',
      dateCreated: '2024-01-02T00:00:00.000Z',
      mainEntity: {
        '@type': 'Person',
        name: 'Nate',
        sameAs: ['https://nate.example'],
        interactionStatistic: [
          {
            '@type': 'InteractionCounter',
            interactionType: 'https://schema.org/FollowAction',
            userInteractionCount: 12,
          },
        ],
        agentInteractionStatistic: [
          {
            '@type': 'InteractionCounter',
            interactionType: 'https://schema.org/WriteAction',
            userInteractionCount: 40,
          },
          {
            '@type': 'InteractionCounter',
            interactionType: 'https://schema.org/FollowAction',
            userInteractionCount: 3,
          },
        ],
      },
    });
  });

  it('describes a federated account by its origin, never by the account Mention minted for it', () => {
    const profile = {
      id: 'u2',
      username: 'gargron@mastodon.social',
      name: { displayName: 'Eugen Rochko' },
      // Mention's discovery date and its own follow graph: true of the minted
      // Oxy account, false of the person.
      createdAt: '2026-03-29T12:35:35.711Z',
      _count: { followers: 0, following: 0 },
      type: 'federated',
      isFederated: true,
      federation: { actorUri: 'https://mastodon.social/users/Gargron', domain: 'mastodon.social' },
    };

    const known = mapProfileOg(profile, {
      postsCount: 470,
      remote: { followersCount: 382900, followingCount: 743, joinedAt: '2016-03-16T00:00:00.000Z' },
    });
    expect(known?.jsonLd).toMatchObject({
      dateCreated: '2016-03-16T00:00:00.000Z',
      mainEntity: {
        sameAs: ['https://mastodon.social/users/Gargron'],
        interactionStatistic: [
          { interactionType: 'https://schema.org/FollowAction', userInteractionCount: 382900 },
        ],
        agentInteractionStatistic: [
          { interactionType: 'https://schema.org/WriteAction', userInteractionCount: 470 },
          { interactionType: 'https://schema.org/FollowAction', userInteractionCount: 743 },
        ],
      },
    });

    // The origin reported nothing: no date and no counts, rather than Mention's.
    const unknown = mapProfileOg(profile, {});
    expect(unknown?.jsonLd).not.toHaveProperty('dateCreated');
    const entity = unknown?.jsonLd?.mainEntity as Record<string, unknown>;
    expect(entity).not.toHaveProperty('interactionStatistic');
    expect(entity).not.toHaveProperty('agentInteractionStatistic');
  });
});

describe('mapProfileOg localized titles', () => {
  const ALL_LANGUAGES = [
    'ar' as const,
    'bn' as const,
    'ca' as const,
    'de' as const,
    'en' as const,
    'es' as const,
    'fr' as const,
    'hi' as const,
    'id' as const,
    'it' as const,
    'ja' as const,
    'pt' as const,
    'ru' as const,
    'tr' as const,
    'zh' as const,
  ];

  const expectedWithDisplayName: Record<string, string> = {
    ar: 'Nate (@nate) على Mention',
    bn: 'Mention-এ Nate (@nate)',
    ca: 'Nate (@nate) a Mention',
    de: 'Nate (@nate) auf Mention',
    en: 'Nate (@nate) on Mention',
    es: 'Nate (@nate) en Mention',
    fr: 'Nate (@nate) sur Mention',
    hi: 'Mention पर Nate (@nate)',
    id: 'Nate (@nate) di Mention',
    it: 'Nate (@nate) su Mention',
    ja: 'Nate (@nate) - Mention',
    pt: 'Nate (@nate) no Mention',
    ru: 'Nate (@nate) в Mention',
    tr: 'Nate (@nate) - Mention',
    zh: 'Nate (@nate) - Mention',
  };

  const expectedNoDisplayName: Record<string, string> = {
    ar: '@nate على Mention',
    bn: 'Mention-এ @nate',
    ca: '@nate a Mention',
    de: '@nate auf Mention',
    en: '@nate on Mention',
    es: '@nate en Mention',
    fr: '@nate sur Mention',
    hi: 'Mention पर @nate',
    id: '@nate di Mention',
    it: '@nate su Mention',
    ja: '@nate - Mention',
    pt: '@nate no Mention',
    ru: '@nate в Mention',
    tr: '@nate - Mention',
    zh: '@nate - Mention',
  };

  it('localizes the title for all 15 interface languages with display name', () => {
    for (const lang of ALL_LANGUAGES) {
      const og = mapProfileOg(
        { username: 'nate', name: { displayName: 'Nate' }, bio: 'bio' },
        {},
        { interfaceLanguage: lang },
      );
      expect(og?.title).toBe(expectedWithDisplayName[lang]);
    }
  });

  it('localizes the title for all 15 interface languages without display name', () => {
    for (const lang of ALL_LANGUAGES) {
      const og = mapProfileOg({ username: 'nate' }, {}, { interfaceLanguage: lang });
      expect(og?.title).toBe(expectedNoDisplayName[lang]);
    }
  });

  it('keeps the English title when no hl is provided', () => {
    const og = mapProfileOg(
      { username: 'nate', name: { displayName: 'Nate' } },
      {},
      { interfaceLanguage: undefined },
    );
    expect(og?.title).toBe('Nate (@nate) on Mention');
    const noDisplayName = mapProfileOg({ username: 'nate' }, {}, { interfaceLanguage: undefined });
    expect(noDisplayName?.title).toBe('@nate on Mention');
  });

  it('keeps the English title when an unknown hl is provided', () => {
    const og = mapProfileOg(
      { username: 'nate', name: { displayName: 'Nate' } },
      {},
      { interfaceLanguage: 'xx' },
    );
    expect(og?.title).toBe('Nate (@nate) on Mention');
    const noDisplayName = mapProfileOg({ username: 'nate' }, {}, { interfaceLanguage: 'xx' });
    expect(noDisplayName?.title).toBe('@nate on Mention');
  });

  it('descriptions stay in English regardless of hl', () => {
    const og = mapProfileOg(
      { username: 'nate', name: { displayName: 'Nate' }, bio: 'bio' },
      {},
      { interfaceLanguage: 'fr' },
    );
    expect(og?.description).toBe('bio');

    const noBio = mapProfileOg(
      { username: 'nate', name: { displayName: 'Nate' } },
      {},
      { interfaceLanguage: 'ja' },
    );
    expect(noBio?.description).toBe(
      'Nate (@nate) is on Mention. See their posts, replies and media.',
    );

    const noDisplayName = mapProfileOg({ username: 'nate' }, {}, { interfaceLanguage: 'de' });
    expect(noDisplayName?.description).toBe(
      '@nate is on Mention. See their posts, replies and media.',
    );
  });

  it('adult profiles localize the title but keep the English description', () => {
    const og = mapProfileOg(
      { username: 'adult_user', name: { displayName: 'Adult User' } },
      {},
      { adult: true, interfaceLanguage: 'fr' },
    );
    expect(og?.title).toBe('Adult User (@adult_user) sur Mention');
    expect(og?.description).toBe('@adult_user on Mention.');
  });

  it('localized title matches og:title and twitter:title in the rendered meta block', () => {
    const og = mapProfileOg(
      { username: 'nate', name: { displayName: 'Nate' } },
      {},
      { interfaceLanguage: 'es' },
    );
    expect(og).not.toBeNull();
    expect(og?.title).toBe('Nate (@nate) en Mention');
    const html = buildOgMetaHtml(og as OgData);
    expect(html).toContain(
      '<meta data-mention-seo="true" property="og:title" content="Nate (@nate) en Mention">',
    );
    expect(html).toContain(
      '<meta data-mention-seo="true" name="twitter:title" content="Nate (@nate) en Mention">',
    );
  });

  it('localized title reaches the HTML document title tag', () => {
    const og = mapProfileOg(
      { username: 'nate', name: { displayName: 'Nate' } },
      {},
      { interfaceLanguage: 'de' },
    );
    expect(og).not.toBeNull();
    const html = renderShellWithOg(SHELL, og);
    expect(html).toContain('<title data-mention-seo="true">Nate (@nate) auf Mention</title>');
    expect(html).not.toContain('<title>Mention</title>');
  });

  it('localized title reaches the Bloom document head', () => {
    const og = mapProfileOg(
      { username: 'nate', name: { displayName: 'Nate' } },
      {},
      { interfaceLanguage: 'pt' },
    );
    expect(og).not.toBeNull();
    const head = buildDocumentHeadHtml(og as OgData);
    expect(head).toContain(
      '<title data-mention-seo="true" data-bloom-head="server">Nate (@nate) no Mention</title>',
    );
  });

  it('handles a regional tag by its base language', () => {
    const og = mapProfileOg({ username: 'nate' }, {}, { interfaceLanguage: 'pt-BR' });
    // pt-BR → pt
    expect(og?.title).toBe('@nate no Mention');
  });

  it('handles a federated profile with localized title', () => {
    const og = mapProfileOg(
      {
        username: 'gargron@mastodon.social',
        name: { displayName: 'Eugen Rochko' },
        type: 'federated',
        isFederated: true,
      },
      {},
      { interfaceLanguage: 'ja' },
    );
    expect(og?.title).toBe('Eugen Rochko (@gargron@mastodon.social) - Mention');
  });
});

describe('mapPostOg', () => {
  /** A post carrying no sensitivity signal — the ordinary unfurl path. */
  const SAFE: PostOgSafety = { requiresWarning: false };

  const base = {
    id: 'p1',
    // Canonical Oxy `User` shape: `name.displayName`, `username`, and an absolute
    // federated avatar URL — which the card must serve through our own proxy.
    user: {
      id: 'u1',
      username: 'nate',
      name: { displayName: 'Nate' },
      avatar: 'https://cdn/a.png',
    },
    content: { text: 'hello world' },
  } as unknown as HydratedPost;

  it('builds the author title, sliced description, and post url', () => {
    const og = mapPostOg(base, 'p1', SAFE);
    expect(og.title).toBe('Nate on Mention: "hello world"');
    expect(og.description).toBe('hello world');
    expect(og.url).toBe('https://mention.earth/p/p1');
    expect(og.type).toBe('article');
    // no media/documents → falls back to the author avatar, through the proxy.
    expect(og.image).toBe(
      'http://localhost:4110/media/proxy?url=https%3A%2F%2Fcdn%2Fa.png&variant=w320',
    );
    expect(og.jsonLd).toMatchObject({ '@type': 'SocialMediaPosting' });
  });

  it('falls back to @handle when the author has no display name', () => {
    const post = { ...base, user: { ...base.user, name: {} } } as HydratedPost;
    expect(mapPostOg(post, 'p1', SAFE).title).toBe('@nate on Mention: "hello world"');
  });

  it('describes mentions by the labels a reader sees, never their markup', () => {
    const post = {
      ...base,
      content: {
        text: 'Thanks [@Nate](nate). Publicado en El Intermedio [@@el-intermedio-laSexta@flipboard.com](https://flipboard.com/@lasexta/el-intermedio-ojb3t28iz)',
      },
    } as HydratedPost;
    const og = mapPostOg(post, 'p1', SAFE);
    const reader = 'Thanks Nate. Publicado en El Intermedio @el-intermedio-laSexta@flipboard.com';
    expect(og.description).toBe(reader);
    expect(og.jsonLd).toMatchObject({ text: reader });
    expect(og.title).toBe(
      'Nate on Mention: "Thanks Nate. Publicado en El Intermedio @el-intermedio-laSexta@flipbo…"',
    );
  });

  it('truncates the description to 200 characters', () => {
    const post = { ...base, content: { text: 'x'.repeat(500) } } as HydratedPost;
    expect(mapPostOg(post, 'p1', SAFE).description).toHaveLength(200);
  });

  it('falls back to the boosted original text when the boost body is empty', () => {
    // A boost carries an intentionally empty body; its text lives on the embedded
    // original (hydrated at maxDepth:1). The OG description must not be blank.
    const repost = {
      ...base,
      content: { text: '' },
      originalPost: { id: 'orig', content: { text: 'the boosted original body' } },
    } as unknown as HydratedPost;
    expect(mapPostOg(repost, 'b1', SAFE).description).toBe('the boosted original body');
  });

  it('never borrows the quoted post’s words or media for a quote’s card', () => {
    const quoted = {
      id: 'orig',
      content: {
        text: 'the quoted words',
        media: [{ id: 'm', type: 'image', url: 'https://m/quoted.jpg' }],
      },
    };
    const quote = {
      ...base,
      content: { text: '' },
      originalPost: quoted,
      quotedPost: quoted,
    } as unknown as HydratedPost;

    const og = mapPostOg(quote, 'q1', SAFE);

    expect(JSON.stringify(og)).not.toContain('quoted.jpg');
    expect(JSON.stringify(og)).not.toContain('the quoted words');
  });

  it('prefers media url over thumb/poster/documents/avatar', () => {
    const post = {
      ...base,
      content: {
        text: 't',
        media: [{ id: 'm', type: 'image', url: 'https://m/u.jpg', thumbUrl: 'https://m/t.jpg' }],
      },
      documents: [{ url: 'https://l', image: 'https://l/i.jpg' }],
    } as unknown as HydratedPost;
    expect(mapPostOg(post, 'p1', SAFE).image).toBe('https://m/u.jpg');
  });

  it('uses the FIRST link-preview image when there is no media', () => {
    const post = {
      ...base,
      content: { text: 't' },
      documents: [
        { canonicalUrl: 'https://l', imageUrl: 'https://l/i.jpg' },
        { canonicalUrl: 'https://l2', imageUrl: 'https://l2/i.jpg' },
      ],
    } as unknown as HydratedPost;
    expect(mapPostOg(post, 'p1', SAFE).image).toBe('https://l/i.jpg');
  });
});

describe('mapPostOg for search', () => {
  const SAFE: PostOgSafety = { requiresWarning: false };
  const author = {
    id: 'u1',
    username: 'nate',
    name: { displayName: 'Nate' },
    avatar: 'https://cdn/a.png',
  };

  function post(overrides: Record<string, unknown>): HydratedPost {
    return {
      id: 'p1',
      user: author,
      content: { text: 'hello world' },
      metadata: { createdAt: '2026-10-01T10:00:00.000Z', updatedAt: '2026-10-01T11:00:00.000Z' },
      engagement: { likes: 12, reposts: 3, replies: 4 },
      ...overrides,
    } as unknown as HydratedPost;
  }

  it('titles a long post with its opening, cut at a word', () => {
    const text =
      'Mention federates with the whole fediverse, and this sentence keeps going well past seventy characters';
    const og = mapPostOg(post({ content: { text } }), 'p1', SAFE);
    expect(og.title).toBe(
      'Nate on Mention: "Mention federates with the whole fediverse, and this sentence keeps…"',
    );
  });

  it('describes a post with no words instead of leaving it blank', () => {
    const og = mapPostOg(
      post({
        content: { text: '', media: [{ id: 'm', type: 'image', url: 'https://cdn/p.jpg' }] },
      }),
      'p1',
      SAFE,
    );
    expect(og.title).toBe('Nate on Mention');
    expect(og.description).toBe('A post by Nate (@nate) on Mention.');
  });

  it("preloads the post's first image at the URL its media card requests", () => {
    const og = mapPostOg(
      post({
        content: {
          text: 'look',
          media: [
            {
              id: 'm',
              type: 'image',
              url: 'https://cdn/p.jpg',
              thumbUrl: 'https://cdn/p.jpg?variant=w320',
            },
          ],
        },
      }),
      'p1',
      SAFE,
    );
    expect(og.lcpImage).toBe('https://cdn/p.jpg?variant=w320');
    expect(lcpPreloadHtml(og)).toBe(
      '<link rel="preload" as="image" href="https://cdn/p.jpg?variant=w320" fetchpriority="high" data-mention-lcp>',
    );
  });

  it('preloads a profile with a dark banner one image per colour scheme', () => {
    const card = { title: 't', description: 'd', url: 'https://mention.org/@nate' };
    expect(
      lcpPreloadHtml({
        ...card,
        lcpImage: 'https://cdn/light.jpg',
        lcpImageDark: 'https://cdn/dark.jpg',
      }),
    ).toBe(
      '<link rel="preload" as="image" href="https://cdn/light.jpg" media="(prefers-color-scheme: light)" fetchpriority="high" data-mention-lcp>' +
        '<link rel="preload" as="image" href="https://cdn/dark.jpg" media="(prefers-color-scheme: dark)" fetchpriority="high" data-mention-lcp>',
    );
    // Only a dark banner: nothing is preloaded for the light scheme.
    expect(lcpPreloadHtml({ ...card, lcpImageDark: 'https://cdn/dark.jpg' })).toBe(
      '<link rel="preload" as="image" href="https://cdn/dark.jpg" media="(prefers-color-scheme: dark)" fetchpriority="high" data-mention-lcp>',
    );
    // No dark banner: the one preload every scheme shares, unscoped.
    expect(lcpPreloadHtml({ ...card, lcpImage: 'https://cdn/light.jpg' })).toBe(
      '<link rel="preload" as="image" href="https://cdn/light.jpg" fetchpriority="high" data-mention-lcp>',
    );
  });

  it('preloads nothing for a video, a text post or a gated post', () => {
    const video = mapPostOg(
      post({
        content: { text: 'clip', media: [{ id: 'v', type: 'video', url: 'https://cdn/v.mp4' }] },
      }),
      'p1',
      SAFE,
    );
    expect(lcpPreloadHtml(video)).toBe('');
    expect(lcpPreloadHtml(mapPostOg(post({}), 'p1', SAFE))).toBe('');
    const gated = mapPostOg(
      post({
        content: { text: 'x', media: [{ id: 'm', type: 'image', url: 'https://cdn/p.jpg' }] },
      }),
      'p1',
      { requiresWarning: true },
    );
    expect(lcpPreloadHtml(gated)).toBe('');
  });

  it('marks up the post the way search engines read a social posting', () => {
    const og = mapPostOg(post({}), 'p1', SAFE);
    expect(og.jsonLd).toEqual({
      '@context': 'https://schema.org',
      '@type': 'SocialMediaPosting',
      url: 'https://mention.earth/p/p1',
      identifier: 'p1',
      headline: 'hello world',
      // The trail Google shows above the result: the site, the author, the post.
      mainEntityOfPage: {
        '@type': 'WebPage',
        '@id': 'https://mention.earth/p/p1',
        breadcrumb: {
          '@type': 'BreadcrumbList',
          itemListElement: [
            { '@type': 'ListItem', position: 1, name: 'Mention', item: 'https://mention.earth/' },
            { '@type': 'ListItem', position: 2, name: 'Nate', item: 'https://mention.earth/@nate' },
            {
              '@type': 'ListItem',
              position: 3,
              name: 'hello world',
              item: 'https://mention.earth/p/p1',
            },
          ],
        },
      },
      // `text`, not `articleBody`: the property a SocialMediaPosting is read by.
      text: 'hello world',
      datePublished: '2026-10-01T10:00:00.000Z',
      dateModified: '2026-10-01T11:00:00.000Z',
      author: {
        '@type': 'Person',
        name: 'Nate',
        alternateName: '@nate',
        url: 'https://mention.earth/@nate',
        image: 'http://localhost:4110/media/proxy?url=https%3A%2F%2Fcdn%2Fa.png&variant=w320',
      },
      interactionStatistic: [
        {
          '@type': 'InteractionCounter',
          interactionType: 'https://schema.org/LikeAction',
          userInteractionCount: 12,
        },
        {
          '@type': 'InteractionCounter',
          interactionType: 'https://schema.org/ShareAction',
          userInteractionCount: 3,
        },
        {
          '@type': 'InteractionCounter',
          interactionType: 'https://schema.org/CommentAction',
          userInteractionCount: 4,
        },
      ],
      commentCount: 4,
    });
  });

  it('says nothing about counts the author hid', () => {
    const og = mapPostOg(
      post({ engagement: { likes: null, reposts: null, replies: null } }),
      'p1',
      SAFE,
    );
    expect(og.jsonLd).not.toHaveProperty('interactionStatistic');
    expect(og.jsonLd).not.toHaveProperty('commentCount');
  });

  it('cards a video by its poster, never by the video file', () => {
    const og = mapPostOg(
      post({
        content: {
          text: 'clip',
          media: [
            {
              id: 'v',
              type: 'video',
              url: 'https://cdn/v.mp4',
              posterUrl: 'https://cdn/v.jpg',
              durationSec: 42,
            },
          ],
        },
      }),
      'p1',
      SAFE,
    );
    expect(og.image).toBe('https://cdn/v.jpg');
    expect(og.jsonLd?.video).toEqual([
      {
        '@type': 'VideoObject',
        name: 'clip',
        description: 'clip',
        contentUrl: 'https://cdn/v.mp4',
        thumbnailUrl: 'https://cdn/v.jpg',
        uploadDate: '2026-10-01T10:00:00.000Z',
        duration: 'PT42S',
      },
    ]);
  });

  it('describes a video by its alt text, and never leaves it undescribed', () => {
    const video = (overrides: Record<string, unknown>, text: string) =>
      mapPostOg(
        post({
          content: {
            text,
            media: [
              {
                id: 'v',
                type: 'video',
                url: 'https://cdn/v.mp4',
                posterUrl: 'https://cdn/v.jpg',
                ...overrides,
              },
            ],
          },
        }),
        'p1',
        SAFE,
      ).jsonLd?.video as Record<string, unknown>[];

    expect(video({ alt: 'A dog catching a frisbee' }, 'look')[0].description).toBe(
      'A dog catching a frisbee',
    );
    expect(video({}, '')[0].description).toBe('A video posted by Nate (@nate) on Mention.');
  });

  it('links a channel author to its profile at /@<handle>, not the retired /c/ redirect', () => {
    const og = mapPostOg(
      post({ user: { ...author, username: 'news', kind: 'channel' } }),
      'p1',
      SAFE,
    );
    expect((og.jsonLd?.author as Record<string, unknown>).url).toBe('https://mention.earth/@news');
  });

  it('headlines a post with its first 110 characters and pictures a video by its poster', () => {
    const og = mapPostOg(
      post({
        content: {
          text: 'word '.repeat(60),
          media: [
            { id: 'v', type: 'video', url: 'https://cdn/v.mp4', posterUrl: 'https://cdn/v.jpg' },
          ],
        },
      }),
      'p1',
      SAFE,
    );
    expect(Array.from(String(og.jsonLd?.headline)).length).toBeLessThanOrEqual(110);
    expect(String(og.jsonLd?.headline).startsWith('word word')).toBe(true);
    expect(og.jsonLd?.image).toEqual(['https://cdn/v.jpg']);
  });

  it('sizes and describes a photo card', () => {
    const photo = mapPostOg(
      post({
        content: {
          text: 'a',
          media: [
            {
              id: 'm',
              type: 'image',
              url: 'https://cdn/p.jpg',
              width: 1200,
              height: 800,
              alt: 'A cat',
            },
          ],
        },
      }),
      'p1',
      SAFE,
    );
    expect(photo).toMatchObject({
      image: 'https://cdn/p.jpg',
      imageWidth: 1200,
      imageHeight: 800,
      imageAlt: 'A cat',
    });
    expect(photo.jsonLd?.image).toEqual(['https://cdn/p.jpg']);
  });

  it('leaves a boost to its original: not indexed, its links still followed', () => {
    const repost = post({
      content: { text: '' },
      originalPost: { id: 'o', content: { text: 'their words' } },
    });
    expect(mapPostOg(repost, 'b1', SAFE, { isBoost: true }).robots).toBe('noindex,follow');
    expect(mapPostOg(post({}), 'p1', SAFE).robots).toBe('index,follow');
  });

  it.each([
    ['personal', 'Person'],
    ['organization', 'Organization'],
    // An unverified project is somebody's own account.
    ['project', 'Person'],
    ['channel', 'Organization'],
    ['bot', 'Organization'],
    ['community', 'Organization'],
  ] as const)("types a %s author's post as schema.org %s", (kind, type) => {
    const og = mapPostOg(post({ user: { ...author, kind } }), 'p1', SAFE);
    expect((og.jsonLd?.author as Record<string, unknown>)['@type']).toBe(type);
  });

  it('types a bridged account and its posts as a Person, and an Oxy brand as itself', () => {
    const bridged = { username: 'unicef@x.com', kind: 'bot', isFederated: true } as const;
    const profile = mapProfileOg(bridged);
    const authored = mapPostOg(post({ user: { ...author, ...bridged } }), 'p1', SAFE);
    // Unverified at Oxy, a brand all the same.
    const brand = mapProfileOg({ username: 'oxyos', kind: 'project' });
    expect((profile?.jsonLd?.mainEntity as Record<string, unknown>)['@type']).toBe('Person');
    expect((authored.jsonLd?.author as Record<string, unknown>)['@type']).toBe('Person');
    expect((brand?.jsonLd?.mainEntity as Record<string, unknown>)['@type']).toBe('Organization');
  });
});

describe('structured data for brands and posts', () => {
  it('types a verified project as the brand it is', () => {
    const verified = mapProfileOg({ username: 'homiio', kind: 'project', verified: true });
    const own = mapProfileOg({ username: 'nate', kind: 'project' });
    expect((verified?.jsonLd?.mainEntity as Record<string, unknown>)['@type']).toBe('Organization');
    expect((own?.jsonLd?.mainEntity as Record<string, unknown>)['@type']).toBe('Person');
  });
});

describe('mapReplyComment', () => {
  const replier = { id: 'u2', username: 'ana', name: { displayName: 'Ana' } };
  const reply = (overrides: Record<string, unknown>) =>
    ({
      id: 'r1',
      user: replier,
      content: { text: 'nice  post' },
      metadata: { createdAt: '2026-10-02T09:00:00.000Z' },
      ...overrides,
    }) as unknown as HydratedPost;

  it('describes a reply the way a discussion page lists its comments', () => {
    expect(mapReplyComment(reply({}), 'r1')).toEqual({
      '@type': 'Comment',
      url: 'https://mention.earth/p/r1',
      text: 'nice post',
      datePublished: '2026-10-02T09:00:00.000Z',
      author: {
        '@type': 'Person',
        name: 'Ana',
        alternateName: '@ana',
        url: 'https://mention.earth/@ana',
      },
    });
  });

  it('says the words the page shows when it is handed them', () => {
    expect(mapReplyComment(reply({}), 'r1', 'nice\npost')).toMatchObject({ text: 'nice\npost' });
  });

  it('leaves out a reply with no author to name or nothing to say', () => {
    expect(
      mapReplyComment(
        reply({ user: { id: 'x', username: '', name: { displayName: 'Unknown user' } } }),
        'r1',
      ),
    ).toBeNull();
    expect(mapReplyComment(reply({ content: { text: ' ' } }), 'r1')).toBeNull();
  });
});

describe('head metadata without replacement UI', () => {
  it.each([
    '<meta name="description" content="old">',
    '<link rel="canonical" href="https://mention.earth/old">',
    '<script type="application/ld+json">{"old":true}</script>',
  ])('preserves token boundaries when replacing existing SEO: %s', (tag) => {
    const shell = SHELL.replace('</head>', `<scr${tag}ipt id="joined-token"></script></head>`);
    const html = renderShellWithOg(shell, mapProfileOg({ username: 'nate' }));
    expect(html).toContain('<scr ipt id="joined-token">');
    expect(html).not.toContain('<script id="joined-token">');
    // Application scripts in the trusted export remain executable and intact.
    expect(html).toContain('<script src="/_expo/static/js/web/entry.js" defer></script>');
  });

  it.each(['', '<meta name="mention-seo-handoff" content="1">'])(
    'never changes the application body, including shells from the previous rollout: %s',
    (oldMarker) => {
      const shell = SHELL.replace('</head>', `${oldMarker}</head>`);
      const originalBody = shell.slice(shell.indexOf('<body'));
      const profile = mapProfileOg({ username: 'nate', bio: 'SEO_BIO_MUST_NOT_CREATE_A_SCREEN' });
      const post = {
        user: { username: 'nate' },
        content: { text: 'SEO_POST_MUST_NOT_CREATE_A_SCREEN' },
        metadata: { createdAt: '2026-09-01T00:00:00Z' },
      } as unknown as HydratedPost;
      for (const og of [
        profile,
        mapPostOg(post, 'p1', { requiresWarning: false }),
        mapPostOg(post, 'p1', { requiresWarning: true }),
      ]) {
        const html = renderShellWithOg(shell, og);
        expect(html.slice(html.indexOf('<body'))).toBe(originalBody);
        expect(html).not.toContain('data-mention-seo-fallback');
        expect(html).not.toContain('<article');
      }
    },
  );

  it('replaces generic SEO and marks all server-owned tags for the client handoff', () => {
    const shell = SHELL.replace(
      '</head>',
      '<meta name="description" content="generic"><meta name="robots" content="noindex"><meta property="og:title" content="generic"><link rel="canonical" href="https://mention.earth/"><script type="application/ld+json">{"stale":true}</script></head>',
    );
    const html = renderShellWithOg(shell, mapProfileOg({ username: 'nate' }));
    expect(html).not.toContain('generic');
    expect(html).not.toContain('stale');
    expect(html.match(/rel="canonical"/g)).toHaveLength(1);
    expect(html.match(/name="robots"/g)).toHaveLength(1);
    expect(html).toContain('<script data-mention-seo="true" type="application/ld+json">');
    expect(html).toContain('<title data-mention-seo="true">@nate on Mention</title>');
  });
});

describe('homepage social preview', () => {
  it('adds the real JPEG and metadata only to the requested home document', () => {
    const home = mapHomepageOg();
    const html = renderShellWithOg(SHELL, home);
    expect(home.url).toBe(`${config.web.origin}/`);
    expect(html).toContain(`property="og:image" content="${config.web.origin}/og-image.jpg"`);
    expect(html).toContain('property="og:image:width" content="1200"');
    expect(html).toContain('property="og:image:height" content="630"');
    expect(html).toContain('property="og:image:type" content="image/jpeg"');
    expect(html).toContain('name="twitter:image:alt"');
    // The Organization logo is the 512 icon the Bloom build publishes (`/icons/icon-512.png`), and the
    // description promises no app that is not out.
    expect(html).toContain(`"url":"${config.web.origin}/icons/icon-512.png"`);
    expect(html).toContain('"sameAs":["https://github.com/OxyHQ/Mention",');
    expect(home.description).not.toContain('coming soon');
    expect(html.slice(html.indexOf('<body'))).toBe(SHELL.slice(SHELL.indexOf('<body')));
    expect(renderShellWithOg(SHELL, null)).toBe(SHELL);
    const entity = renderShellWithOg(
      html,
      mapProfileOg({ username: 'nate', bio: 'Profile bio', avatar: 'file123' }),
    );
    expect(entity).not.toContain('/og-image.jpg');
    expect(entity).not.toContain('og:image:width');
    expect(entity.match(/rel="canonical"/g)).toHaveLength(1);
  });
  it('keeps the supplied public asset byte-identical', () => {
    const image = readFileSync(resolve(__dirname, '../../../frontend/public/og-image.jpg'));
    expect([...image.subarray(0, 3)]).toEqual([255, 216, 255]);
    expect(createHash('sha256').update(image).digest('hex')).toBe(
      '53f2916d2f7d25e4e1a5c8fab18bb9762bc97c78900d87a9ef5d2001b26e70cf',
    );
  });

  it('cuts text at a word and never through a surrogate pair', () => {
    // 'a' + 60 astral emoji: a UTF-16 slice would split an emoji, leaving a lone half.
    const cut = cutAtWord(`a${'😀'.repeat(60)}`, 40);
    expect(Array.from(cut)).toHaveLength(40);
    expect(cut.endsWith('…')).toBe(true);
    expect(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/.test(cut)).toBe(false);
    expect(cutAtWord('short text', 200)).toBe('short text');
    expect(cutAtWord('one two three four five', 15)).toBe('one two three…');
  });
});
