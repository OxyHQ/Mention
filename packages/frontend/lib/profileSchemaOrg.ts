/**
 * The schema.org type of a profile's entity. Mirrors the server's rule
 * (`schemaOrgProfileType` in the backend renderer): a personal account is a
 * `Person`, and every other kind is an `Organization`, since schema.org has no
 * type for a bot or a community. An unknown kind is a `Person`, as there.
 */
const ORGANIZATION_ACCOUNT_KINDS: ReadonlySet<string> = new Set([
  'organization',
  'project',
  'bot',
  'channel',
  'community',
]);

export function schemaOrgEntityType(kind: string | undefined): 'Person' | 'Organization' {
  return kind && ORGANIZATION_ACCOUNT_KINDS.has(kind) ? 'Organization' : 'Person';
}

/**
 * A profile page's schema.org `ProfilePage`, as the server renders it: its main
 * entity the account (`schemaOrgEntityType`), with the bio and the avatar only
 * when it has them.
 */
export function profilePageJsonLd(account: {
  kind?: string;
  name: string;
  handle: string;
  bio?: string;
  url: string;
  image?: string;
}): Record<string, unknown> {
  return {
    '@context': 'https://schema.org',
    '@type': 'ProfilePage',
    mainEntity: {
      '@type': schemaOrgEntityType(account.kind),
      name: account.name,
      alternateName: `@${account.handle}`,
      description: account.bio || undefined,
      url: account.url,
      image: account.image || undefined,
    },
  };
}
