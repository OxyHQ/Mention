/**
 * THE ONE PLACE Mention touches Oxy's per-application profile contract
 * (OxyHQ/oxy docs/identity/app-profiles.md, ADR 0073).
 *
 * Oxy owns a person's identity and keeps one default profile. Mention (an
 * application with a profile surface) may hold an override of four fields:
 * display name, avatar, bio and links. Per field `source` is `oxy` (show Oxy's
 * value) or `app` (show Mention's, a blank one falling back to Oxy).
 *
 * - READ `GET /app-profiles/self/users/:userId`: as Mention's own workload (its
 *   service token). The application is the verified credential's, never an
 *   argument, so there is no way to ask for another application's profile.
 * - WRITE `PATCH` of the same path: Mention acts for the person
 *   (`X-Oxy-User-Id`, `oxy:app-profiles` in Oxy's registry, ADR 0066): no
 *   scopes, every supported field.
 *
 * The wire types and calls are written against the HTTP contract with the SDK's
 * generic requests because `oxy.appProfiles` (and `@oxy.so/contracts`' wire
 * types) are merged in OxyHQ/oxy#2607 but not released yet (`@oxy.so/core`
 * 7.81.1 and `@oxy.so/contracts` 7.21.0 are the newest published). When they
 * ship, this module becomes `oxy.appProfiles.self.get` / `.actingFor(..).update`
 * and its schemas the contract's; nothing outside this file changes.
 */

import type { ActingFor } from '@oxy.so/core/server';
import { OxyApiError } from '@oxy.so/core';
import { z } from 'zod';
import { getServiceOxyClient } from '../../utils/oxyHelpers';

export const APP_PROFILE_FIELDS = ['displayName', 'avatar', 'bio', 'links'] as const;
export type AppProfileField = (typeof APP_PROFILE_FIELDS)[number];

const sourceSchema = z.enum(['oxy', 'app']);

const linkSchema = z.object({
  url: z.string(),
  title: z.string(),
});
export type AppProfileLink = z.infer<typeof linkSchema>;

/** `accountType` is what schema.org's `Person` vs `Organization` follows. */
export const appProfileAccountTypeSchema = z.enum(['person', 'organization']);
export type AppProfileAccountType = z.infer<typeof appProfileAccountTypeSchema>;

/** `GET|PATCH /app-profiles/self/users/:userId` (`ResolvedAppProfile`). */
export const resolvedAppProfileSchema = z.object({
  userId: z.string(),
  accountType: appProfileAccountTypeSchema,
  /** The EFFECTIVE values: the override where its source is `app`, else Oxy's. */
  profile: z.object({
    displayName: z.string().nullable(),
    avatar: z.string().nullable(),
    bio: z.string().nullable(),
    links: z.array(linkSchema),
  }),
  source: z.object({
    displayName: sourceSchema,
    avatar: sourceSchema,
    bio: sourceSchema,
    links: sourceSchema,
  }),
  supports: z.object({
    displayName: z.boolean(),
    avatar: z.boolean(),
    bio: z.boolean(),
    links: z.boolean(),
    bioMaxLength: z.number().optional(),
    linksMax: z.number().optional(),
  }),
  /** The override's version (`0` when there is none): keys a cache and guards a write. */
  version: z.number().int().nonnegative(),
});
export type ResolvedAppProfile = z.infer<typeof resolvedAppProfileSchema>;

const fieldPatch = <T extends z.ZodType>(value: T) =>
  z.union([
    z.object({ source: z.literal('oxy') }).strict(),
    z.object({ source: z.literal('app'), value }).strict(),
  ]);

/**
 * The body of a profile edit: per field `{ source: 'oxy' }` returns it to Oxy's
 * default and `{ source: 'app', value }` sets Mention's override. Strict, so a
 * field Oxy's contract does not name (`linkToOtherProfiles` is the owner's, never
 * the application's) is refused here rather than forwarded.
 */
export const appProfilePatchSchema = z
  .object({
    displayName: fieldPatch(z.string()),
    avatar: fieldPatch(z.string()),
    bio: fieldPatch(z.string()),
    links: fieldPatch(z.array(linkSchema)),
  })
  .partial()
  .strict()
  .refine((patch) => Object.keys(patch).length > 0, { message: 'Name at least one field' });
export type AppProfilePatch = z.infer<typeof appProfilePatchSchema>;

/** Oxy's codes for a refused profile edit (`APP_PROFILE_ERROR_CODES`). */
export const APP_PROFILE_ERROR_CODES = {
  fieldNotSupported: 'FIELD_NOT_SUPPORTED_FOR_APP',
  notFound: 'APP_PROFILE_NOT_FOUND',
  versionConflict: 'APP_PROFILE_VERSION_CONFLICT',
  scopeRequired: 'APP_PROFILE_SCOPE_REQUIRED',
  nameVerifiedLocked: 'NAME_VERIFIED_LOCKED',
} as const;

/**
 * A profile read or edit Oxy refused, as Mention answers it: the status and a
 * stable `code` the app (and an MCP tool) turns into words. Anything Oxy sent
 * that is not one of the contract's refusals is a 502, never passed through.
 */
export class AppProfileError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'AppProfileError';
  }
}

const MESSAGES: Readonly<Record<string, string>> = {
  [APP_PROFILE_ERROR_CODES.fieldNotSupported]: "Mention can't override that part of your profile.",
  [APP_PROFILE_ERROR_CODES.notFound]: "Mention couldn't find a profile to change for this account.",
  [APP_PROFILE_ERROR_CODES.versionConflict]:
    'Your profile changed somewhere else. Reload it and try again.',
  [APP_PROFILE_ERROR_CODES.scopeRequired]:
    "Mention isn't allowed to change that part of your profile.",
  [APP_PROFILE_ERROR_CODES.nameVerifiedLocked]:
    'Your name is verified, so it can only be changed from your Oxy account.',
};

const REFUSAL_STATUSES: Readonly<Record<string, number>> = {
  [APP_PROFILE_ERROR_CODES.fieldNotSupported]: 400,
  [APP_PROFILE_ERROR_CODES.notFound]: 404,
  [APP_PROFILE_ERROR_CODES.versionConflict]: 409,
  [APP_PROFILE_ERROR_CODES.scopeRequired]: 403,
  [APP_PROFILE_ERROR_CODES.nameVerifiedLocked]: 403,
};

/** Oxy's refusal of a profile call as an {@link AppProfileError}; anything else is rethrown as is. */
export function toAppProfileError(error: unknown): unknown {
  if (!(error instanceof OxyApiError)) return error;
  const status = REFUSAL_STATUSES[error.code];
  if (status === undefined) {
    // A value Oxy's validation refused (a bio past its limit, a link that is no
    // URL): its own sentence is about the person's input and is fit to show.
    return error.status === 400 || error.status === 422
      ? new AppProfileError(400, 'INVALID_APP_PROFILE', error.message)
      : error;
  }
  // The version a conflicting write lost to is Oxy's `details.version`; the
  // app refetches instead of reading it, so it is not forwarded.
  return new AppProfileError(status, error.code, MESSAGES[error.code]);
}

const profilePath = (userId: string) => `/app-profiles/self/users/${encodeURIComponent(userId)}`;

/**
 * What Mention shows for `userId`: the effective values, which of them are
 * Mention's own, and what Mention may override. Read on Mention's own credential
 * (an account's public presentation is the same for every reader), never cached
 * here: the caller decides (the by-handle profile cache holds it with the profile
 * and drops both on Oxy's `profile.updated` and invalidation broadcast).
 *
 * Rejects with an {@link AppProfileError} for Oxy's refusals (`APP_PROFILE_NOT_FOUND`
 * for an unknown, archived or surface-less account: one answer) and rethrows any
 * other failure, so an outage is never read as "no profile".
 */
export async function readAppProfile(userId: string): Promise<ResolvedAppProfile> {
  try {
    const body = await getServiceOxyClient().serviceRequest<unknown>(
      'GET',
      profilePath(userId),
      undefined,
      { cache: false },
    );
    return resolvedAppProfileSchema.parse(body);
  } catch (error) {
    throw toAppProfileError(error);
  }
}

/**
 * Change Mention's override for the account `acting` names, on Mention's declared
 * authority to act for that person (`oxy:app-profiles`, ADR 0066). The account is
 * always the verified request's, never a request value. Answers the profile as it
 * now reads, new `version` included.
 */
export async function updateAppProfile(
  acting: ActingFor,
  patch: AppProfilePatch,
): Promise<ResolvedAppProfile> {
  try {
    const body = await getServiceOxyClient()
      .actingFor(acting)
      .request<unknown>('PATCH', profilePath(acting.accountId), patch, {
        cache: false,
        retry: false,
      });
    return resolvedAppProfileSchema.parse(body);
  } catch (error) {
    throw toAppProfileError(error);
  }
}
