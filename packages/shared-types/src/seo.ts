import type { AccountKind } from '@oxy.so/contracts';
import type { ProfileLayout } from './profileUrls';

/**
 * Mention's official profiles, which the homepage's `Organization` names as
 * itself elsewhere (`sameAs`). Only pages Mention runs, or its parent's page
 * about it: the "Mention" pages on LinkedIn, X and the app stores' other
 * listings can be the unrelated mention.com's.
 */
export const MENTION_OFFICIAL_PROFILE_URLS = [
  'https://github.com/OxyHQ/Mention',
  'https://x.com/MentionbyOxy',
  'https://play.google.com/store/apps/details?id=org.mention.app',
  'https://oxy.so/mention/',
];

/**
 * The origins Mention itself is served on. Those profiles are Mention's alone:
 * another deployment of this software is somebody else's site.
 */
const MENTION_ORIGINS: ReadonlySet<string> = new Set([
  'https://mention.org',
  'https://mention.earth',
]);

/** Whether `origin` (no trailing slash) serves Mention itself, not another deployment of its software. */
export function isMentionOrigin(origin: string): boolean {
  return MENTION_ORIGINS.has(origin);
}

/** The homepage in one language: its address and what it says of itself there. */
export interface HomePageVariant {
  /** The page's language: its `<html lang>` and its `hreflang`. */
  lang: string;
  /** Its address on the web origin: `/` for English, `/?hl=<lang>` for the others. */
  path: string;
  /** `<title>`, `og:title` and `twitter:title`. */
  title: string;
  /** The meta, `og:` and `twitter:` description. */
  description: string;
  /** The page's one `<h1>`. */
  heading: string;
}

/**
 * The languages the homepage is served in, the default (and `x-default`) first.
 * The server's initial HTML and the static sitemap read them.
 */
export const HOME_PAGE_VARIANTS: HomePageVariant[] = [
  {
    lang: 'en',
    path: '/',
    title: 'Mention: social network for the Fediverse and Bluesky',
    description:
      'Mention is a social network by Oxy. Follow people, share posts and join conversations with Mastodon, Bluesky and the Fediverse, on the web and Android.',
    heading: 'Mention: a social network connected to the Fediverse and Bluesky',
  },
  {
    lang: 'es',
    path: '/?hl=es',
    title: 'Mention: la red social del Fediverso y Bluesky',
    description:
      'Mention es la red social de Oxy. Sigue a personas, publica y conversa con Mastodon, Bluesky y todo el Fediverso, en la web y en Android.',
    heading: 'Mention: la red social conectada al Fediverso y a Bluesky',
  },
  {
    lang: 'ca',
    path: '/?hl=ca',
    title: 'Mention: la xarxa social del Fedivers i Bluesky',
    description:
      "Mention és la xarxa social d'Oxy. Segueix persones, publica i conversa amb Mastodon, Bluesky i tot el Fedivers, al web i a Android.",
    heading: 'Mention: la xarxa social connectada al Fedivers i a Bluesky',
  },
];

/** The variant `?hl=` names; the default for none, or for a language the page is not in. */
export function homePageVariant(language: unknown): HomePageVariant {
  return HOME_PAGE_VARIANTS.find((variant) => variant.lang === language) ?? HOME_PAGE_VARIANTS[0];
}

/**
 * The site's own structured data: who publishes it, what it is called, and the
 * apps it is.
 *
 * Google reads `WebSite.name` (and `alternateName`) for the site name it shows
 * above every result, and `Organization.logo` for the logo beside it. It is the
 * homepage's, served in the backend's initial HTML alone.
 *
 * Mention's own origins also name Oxy, the parent organization, and the Android
 * app; another deployment names only itself and its web app.
 */
export interface SiteIdentity {
  /** The web origin, without a trailing slash: `https://mention.org`. */
  origin: string;
  /** The brand name: `Mention`. */
  name: string;
  /**
   * The deployment's own logo (`branding.logoUrl`), when it has one. Without
   * it the site's published icon stands in: Mention's, at a size Google
   * accepts for a logo.
   */
  logoUrl?: string;
}

const OXY_ORGANIZATION = {
  '@type': 'Organization',
  '@id': 'https://oxy.so/#organization',
  name: 'Oxy',
  legalName: 'Oxy Platforms, Inc.',
  url: 'https://oxy.so/',
};

const ANDROID_APP_URL = 'https://play.google.com/store/apps/details?id=org.mention.app';

export function siteStructuredData({
  origin,
  name,
  logoUrl,
}: SiteIdentity): Record<string, unknown> {
  const mention = isMentionOrigin(origin);
  const url = `${origin}/`;
  const organizationId = `${origin}/#organization`;
  const publisher = { '@id': organizationId };
  const host = new URL(origin).hostname;
  const socialName = `${name} social network`;
  const app = {
    applicationCategory: 'SocialNetworkingApplication',
    offers: { '@type': 'Offer', price: '0', priceCurrency: 'USD' },
    publisher,
  };
  const organization = {
    '@type': mention ? ['Organization', 'Brand'] : 'Organization',
    '@id': organizationId,
    name,
    ...(mention ? { alternateName: [`${name} by Oxy`, socialName, host] } : {}),
    url,
    logo: logoUrl
      ? { '@type': 'ImageObject', url: logoUrl }
      : {
          '@type': 'ImageObject',
          url: `${origin}/icons/icon-512.png`,
          width: 512,
          height: 512,
        },
    ...(mention
      ? {
          description: `${name} is a social network by Oxy, connected to the Fediverse over ActivityPub and bridged with Bluesky.`,
          parentOrganization: { '@id': OXY_ORGANIZATION['@id'] },
          sameAs: MENTION_OFFICIAL_PROFILE_URLS,
        }
      : {}),
  };
  return {
    '@context': 'https://schema.org',
    '@graph': [
      ...(mention ? [OXY_ORGANIZATION] : []),
      organization,
      {
        '@type': 'WebSite',
        '@id': `${origin}/#website`,
        name,
        alternateName: mention ? [host, socialName] : host,
        url,
        ...(mention ? { inLanguage: HOME_PAGE_VARIANTS.map((variant) => variant.lang) } : {}),
        publisher,
        // The app's search page reads `?q=`. Google retired the sitelinks search
        // box in November 2024, so this no longer draws a box in its results; it
        // still states, in schema.org's own terms, how the site is searched, for
        // every other reader.
        potentialAction: {
          '@type': 'SearchAction',
          target: { '@type': 'EntryPoint', urlTemplate: `${origin}/search?q={search_term_string}` },
          'query-input': 'required name=search_term_string',
        },
      },
      {
        '@type': 'WebApplication',
        '@id': `${origin}/#webapp`,
        name,
        url,
        operatingSystem: 'Web',
        ...app,
      },
      ...(mention
        ? [
            {
              '@type': 'MobileApplication',
              '@id': `${origin}/#android`,
              name,
              operatingSystem: 'Android',
              installUrl: ANDROID_APP_URL,
              ...app,
            },
          ]
        : []),
    ],
  };
}

/**
 * Kinds that are not an individual. schema.org has no type for a bot or an
 * online community, and Google reads a profile's entity only as a `Person` or an
 * `Organization` — "a school, NGO, corporation, club, etc.", and a community is
 * the club.
 */
const ORGANIZATION_KINDS: ReadonlySet<AccountKind> = new Set([
  'organization',
  'bot',
  'channel',
  'community',
]);

/**
 * The brands Oxy runs, by handle: not every one is a verified project there
 * (`@oxyos` is unverified, `@faircoin` an unverified organization).
 */
const BRAND_HANDLES: ReadonlySet<string> = new Set([
  'oxy',
  'mention',
  'faircoin',
  'oxyos',
  'syra',
  'peable',
  'homiio',
]);

/**
 * The schema.org type of an account, as a profile page and a post's author name
 * it. The server's initial HTML and the app's head both read it.
 *
 * `Organization` is a brand ({@link BRAND_HANDLES}, or a `project` Oxy
 * verified), or a local organization, bot, channel or community. An account
 * from another server is a `Person` whatever kind Oxy holds for it: a bridge
 * declares everyone it mirrors a bot. So is an unverified `project` (somebody's
 * own account), a personal account and a kind nobody stated.
 *
 * A local account whose page is a `publication` ({@link ProfileLayout}) is an
 * `Organization` whatever its kind: the page presents a publisher, not a person.
 */
export function schemaOrgProfileType(account: {
  kind?: AccountKind;
  verified?: boolean;
  /** The handle; a remote account's carries its domain (`user@host`). */
  username?: string | null;
  isFederated?: boolean;
  /** The page's resolved layout (`resolveProfileLayout`), when the caller knows it. */
  layout?: ProfileLayout;
  /**
   * What Oxy says the account is (`GET /app-profiles/self/users/:userId`):
   * `organization` for an organization, project, community or channel, `person`
   * for a personal account or a bot. When the caller has it, it decides what the
   * rules above leave open; it never overrides a remote account (a bridge declares
   * everyone it mirrors a bot), a publication page or a brand.
   */
  accountType?: 'person' | 'organization';
}): 'Person' | 'Organization' {
  if (account.kind === 'project' && account.verified) return 'Organization';
  if (account.isFederated || account.username?.includes('@')) return 'Person';
  if (account.layout === 'publication') return 'Organization';
  if (account.username && BRAND_HANDLES.has(account.username.toLowerCase())) return 'Organization';
  if (account.accountType)
    return account.accountType === 'organization' ? 'Organization' : 'Person';
  return account.kind && ORGANIZATION_KINDS.has(account.kind) ? 'Organization' : 'Person';
}
