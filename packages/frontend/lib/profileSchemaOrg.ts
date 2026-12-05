import type { AccountKind } from '@oxy.so/contracts';
import { schemaOrgProfileType } from '@mention/shared-types/seo';

/**
 * The schema.org type of a profile's entity, by the server's own rule
 * (`schemaOrgProfileType`), from the profile as the app holds it.
 */
export function schemaOrgEntityType(profile: {
  kind?: AccountKind;
  verified?: unknown;
  username?: string;
  isFederated?: unknown;
}): 'Person' | 'Organization' {
  return schemaOrgProfileType({
    kind: profile.kind,
    verified: profile.verified === true,
    username: profile.username,
    isFederated: profile.isFederated === true,
  });
}

/**
 * A profile page's schema.org `ProfilePage`, as the server renders it: its main
 * entity the account (`schemaOrgEntityType`), with the bio and the avatar only
 * when it has them.
 */
export function profilePageJsonLd(account: {
  kind?: string;
  verified?: boolean;
  isFederated?: boolean;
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
      '@type': schemaOrgEntityType({
        kind: account.kind as AccountKind | undefined,
        verified: account.verified,
        username: account.handle,
        isFederated: account.isFederated,
      }),
      name: account.name,
      alternateName: `@${account.handle}`,
      description: account.bio || undefined,
      url: account.url,
      image: account.image || undefined,
    },
  };
}
