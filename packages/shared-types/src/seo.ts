import type { AccountKind } from '@oxy.so/contracts';
import type { ProfileLayout } from './profileUrls';

/**
 * The site's own structured data: who publishes it, what it is called, and the
 * web app it is. The mobile apps are in no store yet, so none is declared.
 *
 * Google reads `WebSite.name` (and `alternateName`) for the site name it shows
 * above every result, and `Organization.logo` for the logo beside it. It is the
 * homepage's, and lives here because two renderers emit it — the backend's
 * initial HTML and the app's head once it has loaded, which replaces the
 * former — and a second copy is how they would come to disagree.
 */
export interface SiteIdentity {
  /** The web origin, without a trailing slash: `https://mention.earth`. */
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

export function siteStructuredData({
  origin,
  name,
  logoUrl,
}: SiteIdentity): Record<string, unknown> {
  const url = `${origin}/`;
  const organizationId = `${origin}/#organization`;
  return {
    '@context': 'https://schema.org',
    '@graph': [
      {
        '@type': 'Organization',
        '@id': organizationId,
        name,
        url,
        logo: logoUrl
          ? { '@type': 'ImageObject', url: logoUrl }
          : {
              '@type': 'ImageObject',
              url: `${origin}/icons/icon-512.png`,
              width: 512,
              height: 512,
            },
      },
      {
        '@type': 'WebSite',
        '@id': `${origin}/#website`,
        name,
        alternateName: new URL(origin).hostname,
        url,
        publisher: { '@id': organizationId },
        // The app's search page reads `?q=` (`app/(app)/search/index.tsx`).
        // Google retired the sitelinks search box in November 2024, so this no
        // longer draws a box in its results; it still states, in schema.org's
        // own terms, how the site is searched, for every other reader.
        potentialAction: {
          '@type': 'SearchAction',
          target: { '@type': 'EntryPoint', urlTemplate: `${origin}/search?q={search_term_string}` },
          'query-input': 'required name=search_term_string',
        },
      },
      {
        '@type': 'WebApplication',
        name,
        url,
        operatingSystem: 'Web',
        applicationCategory: 'SocialNetworkingApplication',
        offers: { '@type': 'Offer', price: '0', priceCurrency: 'USD' },
        publisher: { '@id': organizationId },
      },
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
