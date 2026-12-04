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
