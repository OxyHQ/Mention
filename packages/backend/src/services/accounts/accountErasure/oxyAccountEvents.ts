/**
 * THE ONE PLACE Mention touches Oxy's account-event contract (OxyHQ/Mention#1169).
 *
 * Oxy signs an `account.deleted` Security Event Token for every relying
 * application when a person deletes their account. It pushes the token to
 * `POST /webhooks/oxy/account-events` and also serves it from a pull feed. Both
 * paths come through here, so this module is the only file that knows the SDK's
 * method names and result shapes.
 *
 * The verification itself (signature against Oxy's JWKS, `typ: secevent+jwt`,
 * issuer, audience = this application's service credential) is
 * `@oxy.so/core`'s `verifyAccountEvent` (>= 1.13.0). This file only narrows the
 * handle and names the SDK's refusal.
 */

import type {
  OxyAccountEvent,
  OxyAccountEventFeedItem,
  OxyAccountEventFeedPage,
} from '@oxy.so/core/server';
import { getServiceOxyClient } from '../../../utils/oxyHelpers';

export type { OxyAccountEvent, OxyAccountEventFeedItem, OxyAccountEventFeedPage };

/**
 * A verified `profile.updated` event (OxyHQ/oxy docs/identity/account-events.md): the
 * profile Mention shows for `userId` changed in `fields`. A notice, not a
 * payload: it carries no values, no username and nothing about any other
 * application. Written here until `@oxy.so/core` releases `OxyProfileUpdatedEvent`
 * (merged in OxyHQ/oxy#2607, unpublished in 7.81.1).
 */
export interface OxyProfileUpdatedEvent {
  eventId: string;
  type: 'profile.updated';
  userId: string;
  fields: ReadonlyArray<'displayName' | 'avatar' | 'bio' | 'links'>;
  occurredAt: string;
  applicationId: string;
  issuedAt: number;
}

/**
 * What a signed token from Oxy turned out to carry, once its signature, issuer
 * and audience were verified: an account deletion, a profile notice, or an event
 * type this build does not know (`unknown`, which is acknowledged, never failed:
 * Oxy retries a non-2xx and finally dead-letters it, so a new event type added
 * on Oxy's side must not turn into a retry storm here).
 */
export type VerifiedAccountEvent = OxyAccountEvent | OxyProfileUpdatedEvent | { type: 'unknown' };

/** The SDK's server lane, with the `verifyEvent` an `@oxy.so/core` that knows `profile.updated` adds. */
interface AccountEventsLane {
  verify(token: string): Promise<OxyAccountEvent>;
  verifyEvent?(token: string): Promise<OxyAccountEvent | OxyProfileUpdatedEvent>;
}

/** The SDK's wording for a token that verified and carries an event it does not return. */
const UNKNOWN_EVENT_MESSAGE = 'Account event token carries an unknown event';

/**
 * True for the SDK's refusal of a token: bad signature, unknown key, wrong `typ`,
 * wrong audience, malformed payload. Matched by NAME rather than `instanceof`, so a
 * second copy of the SDK in the tree cannot turn a refusal into a retry. A refusal
 * is final (401); any other failure (JWKS unreachable) is worth a retry.
 */
export function isAccountEventRefusal(error: unknown): boolean {
  return error instanceof Error && error.name === 'OxyAccountEventError';
}

/**
 * Verify a token and return the event. Throws on anything but a valid,
 * Oxy-signed `account.deleted` addressed to this application. The audience
 * defaults to the application id of Mention's own service credential.
 */
export async function verifyAccountEvent(token: string): Promise<OxyAccountEvent> {
  const event = await getServiceOxyClient().accountEvents.verify(token);
  return { ...event, username: normalizeUsername(event.username) };
}

/**
 * True for the SDK's refusal of a token that is Oxy's, addressed to Mention and
 * correctly signed, but carries an event type it does not return. The SDK checks
 * signature, `typ`, issuer and audience BEFORE it reads the event, so this error
 * proves a genuine token: it is safe to acknowledge, unlike a bad signature.
 */
export function isUnknownAccountEvent(error: unknown): boolean {
  return isAccountEventRefusal(error) && (error as Error).message === UNKNOWN_EVENT_MESSAGE;
}

/**
 * Verify a webhook token of ANY event type Oxy sends (`verifyEvent`): the same
 * signature, `typ`, issuer and audience checks as {@link verifyAccountEvent}.
 * A genuine token carrying an event this build does not know resolves to
 * `{ type: 'unknown' }`; a forged or misaddressed one still throws.
 *
 * An `@oxy.so/core` older than the one that knows `profile.updated` has no
 * `verifyEvent`: its `verify` reads deletions only and refuses a profile notice
 * as an unknown event, which lands here as `unknown` too, so the delivery is
 * acknowledged either way. Remove the fallback once the pinned core has it.
 */
export async function verifyAnyAccountEvent(token: string): Promise<VerifiedAccountEvent> {
  const lane = getServiceOxyClient().accountEvents as AccountEventsLane;
  try {
    const event = await (lane.verifyEvent ?? lane.verify).call(lane, token);
    return event.type === 'account.deleted'
      ? { ...event, username: normalizeUsername(event.username) }
      : event;
  } catch (error) {
    if (isUnknownAccountEvent(error)) return { type: 'unknown' };
    throw error;
  }
}

/** One page of the pull feed, strictly after `after`. */
export async function listAccountEvents(options: {
  after?: string;
  limit?: number;
}): Promise<OxyAccountEventFeedPage> {
  return getServiceOxyClient().accountEvents.list(options);
}

/**
 * A handle is used to build ActivityPub URLs, so anything that is not a plain
 * handle is treated as absent rather than trusted into a URL.
 */
export function normalizeUsername(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return /^[A-Za-z0-9_.-]{1,64}$/.test(trimmed) ? trimmed : null;
}
