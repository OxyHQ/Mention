import type { AccountKind } from '@oxy.so/contracts';

/**
 * The site's own structured data: who publishes it, what it is called, and the
 * app it is on every platform.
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
              url: `${origin}/icons/mention-512.png`,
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
        '@type': 'MobileApplication',
        name,
        operatingSystem: 'iOS, Android, Web',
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
 * The schema.org type of an account, as a profile page and a post's author name
 * it. The server's initial HTML and the app's head both read it.
 *
 * `Organization` is a brand. A `project` is one only when Oxy verified it as
 * such; otherwise it is somebody's own account, and a `Person` to a reader, as
 * is a personal account and a kind nobody stated.
 */
export function schemaOrgProfileType(account: {
  kind?: AccountKind;
  verified?: boolean;
}): 'Person' | 'Organization' {
  if (account.kind === 'project') return account.verified ? 'Organization' : 'Person';
  return account.kind && ORGANIZATION_KINDS.has(account.kind) ? 'Organization' : 'Person';
}
