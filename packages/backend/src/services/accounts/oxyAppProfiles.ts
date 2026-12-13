/**
 * THE ONE PLACE Mention touches Oxy's per-application profile contract
 * (OxyHQ/oxy ADR 0073; `@oxy.so/contracts` `appProfiles`, `@oxy.so/core` `oxy.appProfiles`).
 *
 * Oxy owns a person's identity and keeps one default profile. Mention (an
 * application with a profile surface) may hold an override of four fields:
 * display name, avatar, bio and links. Per field `source` is `oxy` (show the Oxy
 * account's value) or `app` (show Mention's, a blank one falling back to Oxy's).
 *
 * - READ `oxy.appProfiles.self.get(userId)`: as Mention's own workload (its
 *   service token). The application is the verified credential's, never an
 *   argument, so there is no way to ask for another application's profile.
 * - WRITE `oxy.appProfiles.actingFor({ accountId }).update(userId, patch)`:
 *   Mention acts for the person (`X-Oxy-User-Id`, `oxy:app-profiles` in Oxy's
 *   registry, ADR 0066): no scopes, no consent, every supported field.
 */

import {
  APP_PROFILE_ERROR_CODES as CONTRACT_ERROR_CODES,
  appProfilePatchSchema as contractPatchSchema,
  type ResolvedAppProfile,
} from '@oxy.so/contracts';
import { OxyApiError } from '@oxy.so/core';
import type { ActingFor } from '@oxy.so/core/server';
import type { z } from 'zod';
import { getServiceOxyClient } from '../../utils/oxyHelpers';

export type { ResolvedAppProfile };

/**
 * The body of a profile edit: per field `{ source: 'oxy' }` returns it to Oxy's
 * default and `{ source: 'app', value }` sets Mention's override. Oxy's own schema
 * (strict, at least one field), which also names `linkToOtherProfiles`: the
 * owner's choice, never the application's, so a body naming it is refused here
 * rather than forwarded.
 */
export const appProfilePatchSchema = contractPatchSchema.refine(
  (patch) => patch.linkToOtherProfiles === undefined,
  { message: "linkToOtherProfiles is the account holder's own choice" },
);
export type AppProfilePatch = z.infer<typeof appProfilePatchSchema>;

/** Oxy's codes for a refused profile edit, with the one the contract does not name. */
export const APP_PROFILE_ERROR_CODES = {
  fieldNotSupported: CONTRACT_ERROR_CODES.fieldNotSupported,
  notFound: CONTRACT_ERROR_CODES.notFound,
  versionConflict: CONTRACT_ERROR_CODES.versionConflict,
  scopeRequired: CONTRACT_ERROR_CODES.insufficientScope,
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
    return await getServiceOxyClient().appProfiles.self.get(userId);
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
    return await getServiceOxyClient()
      .appProfiles.actingFor(acting)
      .update(acting.accountId, patch);
  } catch (error) {
    throw toAppProfileError(error);
  }
}
