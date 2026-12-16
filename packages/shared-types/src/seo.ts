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

/**
 * The languages Mention's interface ships in: one catalog each in `packages/frontend/locales`. `?hl=` may ask for any of them, on any
 * page; the homepage's own copy ({@link HOME_PAGE_VARIANTS}) exists in fewer.
 */
export const INTERFACE_LANGUAGES = [
  'ar',
  'bn',
  'ca',
  'de',
  'en',
  'es',
  'fr',
  'hi',
  'id',
  'it',
  'ja',
  'pt',
  'ru',
  'tr',
  'zh',
] as const;

/**
 * The interface language a `?hl=` value names: one of {@link INTERFACE_LANGUAGES}, a regional or scripted tag (`pt-BR`, `zh-Hans`) by its
 * language, in any case; none for any other value (`xx`, an array, nothing).
 */
export function interfaceLanguageOf(
  value: unknown,
): (typeof INTERFACE_LANGUAGES)[number] | undefined {
  if (typeof value !== 'string') return undefined;
  const base = value.trim().toLowerCase().split(/[-_]/, 1)[0];
  return INTERFACE_LANGUAGES.find((language) => language === base);
}

/** The variant `?hl=` names; the default for none, or for a language the page is not in. */
export function homePageVariant(language: unknown): HomePageVariant {
  return HOME_PAGE_VARIANTS.find((variant) => variant.lang === language) ?? HOME_PAGE_VARIANTS[0];
}

const PLAY_URL = 'https://play.google.com/store/apps/details?id=org.mention.app';
const GITHUB_URL = 'https://github.com/OxyHQ/Mention';
const OXY_URL = 'https://oxy.so/';
const NEWSROOM_URL = 'https://oxy.so/newsroom/';
const TERMS_URL = 'https://oxy.so/transparency/legal/terms/';
const PRIVACY_URL = 'https://oxy.so/transparency/legal/privacy/';
const HEALTH_PRIVACY_URL = 'https://oxy.so/transparency/legal/health-privacy/';

/** Oxy's legal pages, which the homepage footer links directly: Mention serves none of them and redirects none. */
export const LEGAL_PAGE_URLS = {
  terms: TERMS_URL,
  privacy: PRIVACY_URL,
  /** Consumer Health Data Privacy Policy (Washington My Health My Data Act, Nevada SB 370). */
  healthPrivacy: HEALTH_PRIVACY_URL,
} as const;

/** One link of the homepage's footer: an address of the web origin, or another site's. */
export interface HomePageLink {
  href: string;
  label: string;
}

/** What the homepage says below its description in one language: the "What is Mention?" section and the footer. */
export interface HomePageCopy {
  /** The variant's `lang`. */
  lang: string;
  aboutHeading: string;
  about: string;
  connectsHeading: string;
  /** What the "How Mention connects" line names, in order. */
  connects: string[];
  factsHeading: string;
  facts: string[];
  hashtagsHeading: string;
  /** The footer's links, in order, under a `<nav>` of this name. */
  footerLabel: string;
  footer: HomePageLink[];
}

/**
 * The homepage's words in each language of {@link HOME_PAGE_VARIANTS}: the server writes them into the initial HTML and
 * llms.txt. The app draws none of them (Bloom's edge Worker hides the served HTML from browsers that run scripts).
 *
 * Approved marketing copy: never say "open source", "ad-free" or "no ads" here.
 */
export const HOME_PAGE_COPY: HomePageCopy[] = [
  {
    lang: 'en',
    aboutHeading: 'What is Mention?',
    about:
      'Mention is a social network built by Oxy. You can follow people, share posts, photos, videos and polls, and join conversations on the web and on Android. Mention is connected to the Fediverse over ActivityPub, so you can follow and reply to people on Mastodon and other Fediverse servers, and Bluesky posts and profiles are bridged in too. You sign in with your Oxy account. Your feed shows the people and topics you choose.',
    connectsHeading: 'How Mention connects',
    connects: ['Fediverse (ActivityPub)', 'Bluesky', 'Web', 'Android'],
    factsHeading: 'Facts',
    facts: [
      'Name: Mention. Website: https://mention.org. Built by: Oxy Platforms, Inc. (Delaware, USA).',
      'Type: consumer social network (not a social listening or media monitoring tool).',
      'Connects to: Mastodon and the Fediverse (ActivityPub), and Bluesky.',
      'Sign-in: Oxy account.',
    ],
    hashtagsHeading: 'Popular hashtags',
    footerLabel: 'Mention links',
    footer: [
      { href: PLAY_URL, label: 'Get Mention on Google Play' },
      { href: '/explore', label: 'Explore' },
      { href: '/watch', label: 'Mention Watch' },
      { href: GITHUB_URL, label: 'Mention on GitHub' },
      { href: OXY_URL, label: 'Oxy' },
      { href: NEWSROOM_URL, label: 'Newsroom' },
      { href: TERMS_URL, label: 'Terms' },
      { href: PRIVACY_URL, label: 'Privacy' },
      { href: HEALTH_PRIVACY_URL, label: 'Consumer Health Data Privacy' },
    ],
  },
  {
    lang: 'es',
    aboutHeading: '¿Qué es Mention?',
    about:
      'Mention es una red social creada por Oxy. Puedes seguir a personas, compartir publicaciones, fotos, vídeos y encuestas, y participar en conversaciones en la web y en Android. Mention está conectada al Fediverso mediante ActivityPub, así que puedes seguir y responder a personas de Mastodon y de otros servidores del Fediverso, y las publicaciones y los perfiles de Bluesky también llegan a través de un puente. Inicias sesión con tu cuenta de Oxy. Tu feed muestra las personas y los temas que eliges.',
    connectsHeading: 'Cómo se conecta Mention',
    connects: ['Fediverso (ActivityPub)', 'Bluesky', 'Web', 'Android'],
    factsHeading: 'Datos',
    facts: [
      'Nombre: Mention. Sitio web: https://mention.org. Creada por: Oxy Platforms, Inc. (Delaware, EE. UU.).',
      'Tipo: red social para el público general (no es una herramienta de escucha social ni de seguimiento de medios).',
      'Se conecta con: Mastodon y el Fediverso (ActivityPub), y Bluesky.',
      'Inicio de sesión: cuenta de Oxy.',
    ],
    hashtagsHeading: 'Etiquetas populares',
    footerLabel: 'Enlaces de Mention',
    footer: [
      { href: PLAY_URL, label: 'Descarga Mention en Google Play' },
      { href: '/explore', label: 'Explorar' },
      { href: '/watch', label: 'Mention Watch' },
      { href: GITHUB_URL, label: 'Mention en GitHub' },
      { href: OXY_URL, label: 'Oxy' },
      { href: NEWSROOM_URL, label: 'Sala de prensa' },
      { href: TERMS_URL, label: 'Términos' },
      { href: PRIVACY_URL, label: 'Privacidad' },
      { href: HEALTH_PRIVACY_URL, label: 'Privacidad de datos de salud del consumidor' },
    ],
  },
  {
    lang: 'ca',
    aboutHeading: 'Què és Mention?',
    about:
      "Mention és una xarxa social creada per Oxy. Pots seguir persones, compartir publicacions, fotos, vídeos i enquestes, i participar en converses al web i a Android. Mention està connectada al Fedivers mitjançant ActivityPub, de manera que pots seguir i respondre persones de Mastodon i d'altres servidors del Fedivers, i les publicacions i els perfils de Bluesky també hi arriben a través d'un pont. Inicies la sessió amb el teu compte d'Oxy. El teu feed mostra les persones i els temes que tries.",
    connectsHeading: 'Com es connecta Mention',
    connects: ['Fedivers (ActivityPub)', 'Bluesky', 'Web', 'Android'],
    factsHeading: 'Dades',
    facts: [
      'Nom: Mention. Lloc web: https://mention.org. Creada per: Oxy Platforms, Inc. (Delaware, EUA).',
      'Tipus: xarxa social per al públic general (no és una eina d’escolta social ni de seguiment de mitjans).',
      'Es connecta amb: Mastodon i el Fedivers (ActivityPub), i Bluesky.',
      'Inici de sessió: compte d’Oxy.',
    ],
    hashtagsHeading: 'Etiquetes populars',
    footerLabel: 'Enllaços de Mention',
    footer: [
      { href: PLAY_URL, label: 'Baixa Mention a Google Play' },
      { href: '/explore', label: 'Explora' },
      { href: '/watch', label: 'Mention Watch' },
      { href: GITHUB_URL, label: 'Mention a GitHub' },
      { href: OXY_URL, label: 'Oxy' },
      { href: NEWSROOM_URL, label: 'Sala de premsa' },
      { href: TERMS_URL, label: 'Condicions' },
      { href: PRIVACY_URL, label: 'Privadesa' },
      { href: HEALTH_PRIVACY_URL, label: 'Privacitat de dades de salut del consumidor' },
    ],
  },
];

/** The homepage's words in the language `?hl=` names, the default's for any other. */
export function homePageCopy(language: unknown): HomePageCopy {
  return HOME_PAGE_COPY.find((copy) => copy.lang === language) ?? HOME_PAGE_COPY[0];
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
